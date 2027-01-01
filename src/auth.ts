// Short-lived access tokens backed by a shared session record; renewal rotates.
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  BadRequestException,
} from "@nestjs/common";
import { compare, hashSync } from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db, Session, atomically, url } from "./store";

const secret = process.env.JWT_SECRET || randomBytes(48).toString("hex");
if (url && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32))
  throw new Error("Set a shared signing key");
const credentials = new Map(
  ["clerk", "inspector", "judge"].map((role) => {
    const pass = process.env[role.toUpperCase() + "_PASSWORD"];
    if (url && !pass) throw new Error("Configure role passwords");
    return [role, hashSync(pass || role + "-local", 10)];
  }),
);
const claims = { issuer: "postmark", audience: "console" };
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const issue = (actor: string, sid: string, secretPart: string) => ({
  role: actor,
  token: jwt.sign({ sid }, secret, {
    ...claims,
    subject: actor,
    expiresIn: "10m",
  }),
  refresh: sid + "." + secretPart,
});

@Injectable()
export class Sessions {
  async login(name: string, password: string) {
    if (!(await compare(password, credentials.get(name)!)))
      throw new UnauthorizedException();
    const sid = randomUUID(),
      part = randomBytes(32).toString("hex");
    await db.getRepository(Session).insert({
      sid,
      actor: name,
      refresh: digest(part),
      revoked: false,
      expires: now() + 8 * 3600,
    });
    return issue(name, sid, part);
  }
  // Only one of two simultaneous renewals of a token can win.
  renew(refresh: string) {
    const [sid, part] = String(refresh ?? "").split(".");
    if (!sid || !part) throw new UnauthorizedException();
    return atomically(async (manager) => {
      const repo = manager.getRepository(Session);
      const row = await repo.findOne({
        where: { sid },
        ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
      });
      if (
        !row ||
        row.revoked ||
        row.expires < now() ||
        row.refresh !== digest(part)
      )
        throw new UnauthorizedException("Renewal refused");
      const next = randomBytes(32).toString("hex");
      row.refresh = digest(next);
      await repo.save(row);
      return issue(row.actor, sid, next);
    });
  }
  async logout(refresh: string) {
    const [sid, part] = String(refresh ?? "").split(".");
    if (!sid || !part)
      throw new BadRequestException("Supply the renewal token");
    await db
      .getRepository(Session)
      .update({ sid, refresh: digest(part) }, { revoked: true });
    return { signedOut: true };
  }
}
@Injectable()
export class SessionGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
        secret,
        { ...claims, algorithms: ["HS256"] },
      ) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException("Invalid or expired session");
    }
    const row = await db
      .getRepository(Session)
      .findOneBy({ sid: String(payload.sid) });
    if (!row || row.revoked || row.expires < now())
      throw new UnauthorizedException("Session ended");
    req.actor = payload.sub;
    if (req.params.id && !/^[a-z0-9-]{1,40}$/.test(req.params.id))
      throw new BadRequestException("Invalid identifier");
    return true;
  }
}

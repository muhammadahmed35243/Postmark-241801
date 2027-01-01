import { Entity, PrimaryColumn, Column } from "typeorm";
import {
  IsIn,
  IsString,
  Min,
  IsInt,
  Length,
  Matches,
  IsArray,
  ArrayMaxSize,
} from "class-validator";
export class Note {
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/) tag!: string;
  @IsInt() @Min(0) version!: number;
  @IsString() @Length(1, 90) text!: string;
  @IsIn(["add", "remove"]) op!: string;
  @IsArray() @ArrayMaxSize(256) @IsString({ each: true }) seen!: string[];
}
@Entity()
export class MarginNote {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() actor!: string;
  @Column("simple-json") payload!: Note;
}
@Entity()
export class Dispatch {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column({ default: false }) sent!: boolean;
  @Column({ type: "varchar", nullable: true }) trace!: string | null;
}
@Entity()
export class Bulletin {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column("simple-json") summary!: object;
  @Column({ default: 1 }) deliveries!: number;
  @Column({ type: "varchar", nullable: true }) trace!: string | null;
}
export { visible } from "./orset";

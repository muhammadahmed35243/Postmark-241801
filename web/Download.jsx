import React from "react";
export function Download({ title, data }) {
  return (
    <a
      download={title + ".json"}
      href={
        "data:application/json;charset=utf-8," +
        encodeURIComponent(JSON.stringify(data, null, 2))
      }
    >
      Export JSON
    </a>
  );
}

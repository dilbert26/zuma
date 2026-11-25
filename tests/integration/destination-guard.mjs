import { DevelopmentTargetError } from "./remote-target.mjs";

/** Verifica en el mismo cliente antes de consultar/escribir; permite revertir aun tras un error. */
export function installDestinationGuard(client, verify) {
  const query = client.query.bind(client);
  client.query = function (statement, values, callback) {
    const text = typeof statement === "string" ? statement : statement?.text;
    if (typeof text !== "string") {
      throw new DevelopmentTargetError("query_shape_invalid");
    }
    const control =
      /^\s*(?:BEGIN(?: READ ONLY)?|ROLLBACK|SET LOCAL (?:lock_timeout|statement_timeout) = '[^']+')\s*;?\s*$/i;
    if (control.test(text)) {
      return query(statement, values, callback);
    }
    const cb = typeof values === "function" ? values : callback;
    const args = typeof values === "function" ? [statement] : [statement, values];
    const result = Promise.resolve()
      .then(() => verify(query))
      .then(() => query(...args));
    if (typeof cb === "function") {
      result.then(
        (value) => cb(null, value),
        (error) => cb(error),
      );
      return;
    }
    return result;
  };
}

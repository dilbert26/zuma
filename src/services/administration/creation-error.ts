export class CreationError extends Error {
  readonly code: "busy" | "conflict" | "incomplete" | "forbidden" | "not_found" | "unavailable";
  constructor(code: CreationError["code"]) {
    super("No se confirmó la creación del producto");
    this.name = "CreationError";
    this.code = code;
  }
}

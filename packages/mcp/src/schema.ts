import { Ajv, type Options, type ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { fullFormats } from "ajv-formats/dist/formats.js";
import type { ToolSchema } from "@codemode-mcp-gateway/codemode";

/** A synchronous argument validator returning a public issue message or undefined when valid. */
export type ToolSchemaValidator = (value: unknown) => string | undefined;

export type CompiledToolSchema =
  | { ok: true; schema: ToolSchema; validate: ToolSchemaValidator }
  | { ok: false; message: string; cause?: unknown };

/** Catalog-scoped lazy compilers reused across tools; schemas are cleared after each compile. */
export type SchemaCompilers = {
  draft7?: Ajv;
  draft2020?: Ajv2020;
};

// Validation must not silently rewrite upstream arguments through coercion,
// default insertion, or property removal; tool callbacks receive the submitted data.
const OPTIONS = {
  strict: false,
  strictNumbers: true,
  allErrors: false,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  ownProperties: true,
  addUsedSchema: false,
  logger: false,
} as const satisfies Options;

// Draft-07 ignores $ref siblings; 2020-12 evaluates them.
const DRAFT7_OPTIONS = { ...OPTIONS, ignoreKeywordsWithRef: true } as const satisfies Options;

const COMPILER_OPTIONS = {
  ...OPTIONS,
  validateSchema: false,
  meta: false,
  formats: fullFormats,
} as const satisfies Options;

const DRAFT7_COMPILER_OPTIONS = {
  ...DRAFT7_OPTIONS,
  validateSchema: false,
  meta: false,
  formats: fullFormats,
} as const satisfies Options;

// Reuse meta-schema validators without sharing tool registrations: these engines
// check schemas as data, while each tool compiles its $id/$ref bindings in isolation.
let draft7Meta: Ajv | undefined;
let draft2020Meta: Ajv2020 | undefined;

/** Compile a tool schema in isolation so tool-local $id/$ref names cannot collide. */
export function compileToolSchema(
  schema: ToolSchema,
  compilers?: SchemaCompilers,
): CompiledToolSchema {
  let snapshot: ToolSchema;
  try {
    snapshot = structuredClone(schema);
  } catch (cause) {
    return { ok: false, message: "Input schema could not be copied.", cause };
  }

  const declared = typeof snapshot === "boolean" ? undefined : snapshot.$schema;
  const dialect = typeof declared === "string" ? declared.replace(/#$/, "") : declared;

  const draft7 =
    dialect === "http://json-schema.org/draft-07/schema" ||
    dialect === "https://json-schema.org/draft-07/schema";

  if (
    dialect !== undefined &&
    dialect !== "https://json-schema.org/draft/2020-12/schema" &&
    dialect !== "http://json-schema.org/draft/2020-12/schema" &&
    !draft7
  ) {
    return { ok: false, message: "Input schema must use JSON Schema 2020-12 or draft-07." };
  }

  // Ajv registers canonical meta-schema URIs; aliases describe the same dialect.
  const input =
    typeof snapshot === "boolean" || declared === undefined
      ? snapshot
      : {
          ...snapshot,
          $schema: draft7
            ? "http://json-schema.org/draft-07/schema#"
            : "https://json-schema.org/draft/2020-12/schema",
        };

  const meta = metaValidator(draft7);
  let check: ValidateFunction<unknown>;
  try {
    // Compiler engines disable meta-validation and meta-schemas to use the shared validators
    // above; malformed schemas must still fail discovery before any tool can run.
    if (meta.validateSchema(input) !== true) {
      throw new Error(`schema is invalid: ${meta.errorsText()}`);
    }

    const engine = compiler(draft7, compilers);
    try {
      check = engine.compile<unknown>(input);
    } finally {
      // Clear registered $id/$ref entries so later tools on a shared compiler stay isolated.
      engine.removeSchema();
    }
  } catch (cause) {
    return { ok: false, message: "Input schema is invalid or has unresolved references.", cause };
  }

  // Ajv's synchronous overload can still return an async function for runtime-authored schemas.
  if ("$async" in check && check.$async === true) {
    return { ok: false, message: "Asynchronous input schemas are not supported." };
  }

  const validate: ToolSchemaValidator = (value) => {
    if (check(value)) return undefined;

    const error = check.errors?.[0];
    const message = error?.message ?? "does not match the input schema";

    return `${error?.instancePath || "/"} ${message}.`;
  };

  return { ok: true, schema: snapshot, validate };
}

function metaValidator(draft7: boolean): Ajv | Ajv2020 {
  if (draft7) return (draft7Meta ??= new Ajv({ ...DRAFT7_OPTIONS, validateSchema: true }));

  return (draft2020Meta ??= new Ajv2020({ ...OPTIONS, validateSchema: true }));
}

function compiler(draft7: boolean, compilers?: SchemaCompilers): Ajv | Ajv2020 {
  if (draft7) {
    if (compilers === undefined) return new Ajv(DRAFT7_COMPILER_OPTIONS);

    return (compilers.draft7 ??= new Ajv(DRAFT7_COMPILER_OPTIONS));
  }

  if (compilers === undefined) return new Ajv2020(COMPILER_OPTIONS);

  return (compilers.draft2020 ??= new Ajv2020(COMPILER_OPTIONS));
}

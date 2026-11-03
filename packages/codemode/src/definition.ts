import { type StandardJSONSchemaV1, type StandardSchemaV1 } from "@standard-schema/spec";
import {
  type ToolResult,
  validateTool,
  type SandboxTool,
  type ToolContext,
  type ToolSchema,
} from "./tools.ts";

export type ToolDefinition = {
  description: string;
  /** Descriptive metadata; defineTool binds a native validator to the callback. */
  inputSchema?: ToolSchema;
  execute: SandboxTool;
};

/** Native schemas validate values and export the input contract for discovery adapters. */
export type ToolInputSchema<Input = unknown, Output = Input> = StandardSchemaV1<Input, Output> &
  StandardJSONSchemaV1<Input, Output>;

/**
 * Build a tool whose handler receives the schema's validated output, including transforms.
 * Export and copy input JSON Schema once; the native schema validates calls.
 * JSON Schema export/copy failures throw during definition, before any execution.
 */
export function defineTool<Input, Output>(definition: {
  description: string;
  inputSchema: ToolInputSchema<Input, Output>;
  execute: (args: Output, context: ToolContext) => ToolResult | Promise<ToolResult>;
}): ToolDefinition {
  const schema = definition.inputSchema;

  const inputSchema = structuredClone(
    schema["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
  );

  return {
    description: definition.description,
    inputSchema,
    execute: validateTool(schema, definition.execute),
  };
}

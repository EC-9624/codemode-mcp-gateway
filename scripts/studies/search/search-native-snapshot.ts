import { ok, strictEqual } from "node:assert";
import { parse, type Expression, type Pattern, type PrivateIdentifier } from "acorn";
import { z } from "zod";

strictEqual(
  process.argv.length,
  2,
  "Usage: bun run scripts/studies/search/search-native-snapshot.ts",
);

const revision = "9be4674d1ddf8c469e6461a27a337eeb65f76c2e";
const base = `https://raw.githubusercontent.com/modelcontextprotocol/servers-archived/${revision}/`;

const toolSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
});

const catalogs = [];

for (const entry of [
  { id: "maps", path: "src/google-maps/index.ts", count: 7 },
  { id: "slack", path: "src/slack/index.ts", count: 8 },
]) {
  const response = await fetch(base + entry.path);
  ok(response.ok, `Could not fetch pinned metadata source: ${entry.path}`);
  const source = await response.text();
  const stripped = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  const ast = parse(stripped, { ecmaVersion: "latest", sourceType: "module" });
  const tools = [];

  // Strip TypeScript for parsing only. Never import, eval, or execute upstream source or API handlers.
  for (const statement of ast.body) {
    if (statement.type !== "VariableDeclaration") continue;

    for (const declaration of statement.declarations) {
      const value = declaration.init;

      if (value?.type !== "ObjectExpression") continue;

      const keys = value.properties.flatMap((property) =>
        property.type === "Property" ? [propertyName(property.key)] : [],
      );

      if (!["name", "description", "inputSchema"].every((key) => keys.includes(key))) continue;

      tools.push(toolSchema.parse(literal(value)));
    }
  }

  strictEqual(tools.length, entry.count, `Do not silently capture a partial ${entry.id} catalog.`);
  strictEqual(new Set(tools.map((tool) => tool.name)).size, tools.length);
  catalogs.push({
    id: entry.id,
    repository: "modelcontextprotocol/servers-archived",
    revision,
    source: entry.path,
    sourceSha256: digest(source),
    extraction: "All top-level literal tool definitions; upstream functions were not executed.",
    tools,
  });
}

const license = await fetch(base + "LICENSE");

ok(license.ok);

await Bun.write(
  new URL("../../fixtures/search-native/catalogs.json", import.meta.url),
  JSON.stringify({ version: 1, catalogs }, null, 2) + "\n",
);

await Bun.write(
  new URL("../../fixtures/search-native/LICENSE.txt", import.meta.url),
  await license.text(),
);

console.log(
  JSON.stringify({
    catalogs: catalogs.map((catalog) => ({ id: catalog.id, tools: catalog.tools.length })),
    sourceExecution: false,
    targetConnections: 0,
  }),
);

function literal(node: Expression | Pattern): unknown {
  if (
    node.type === "Literal" &&
    (node.value === null || ["string", "number", "boolean"].includes(typeof node.value))
  )
    return node.value;

  if (node.type === "ArrayExpression")
    return node.elements.map((element) => {
      ok(element !== null && element.type !== "SpreadElement");

      return literal(element);
    });

  if (node.type === "BinaryExpression" && node.operator === "+") {
    ok(node.left.type !== "PrivateIdentifier");
    const left = literal(node.left);
    const right = literal(node.right);
    ok(
      typeof left === "string" && typeof right === "string",
      "Only literal string concatenation is supported.",
    );

    return left + right;
  }

  if (node.type === "ObjectExpression") {
    return Object.fromEntries(
      node.properties.map((property) => {
        ok(
          property.type === "Property" &&
            property.kind === "init" &&
            !property.computed &&
            !property.method,
          "Only literal property assignments are allowed in tool metadata.",
        );

        return [propertyName(property.key), literal(property.value)];
      }),
    );
  }

  throw new Error(`Unsupported metadata expression: ${node.type}`);
}

function propertyName(node: Expression | PrivateIdentifier): string {
  if (node.type === "Identifier") return node.name;

  if (node.type === "Literal" && typeof node.value === "string") return node.value;

  throw new Error("Metadata property names must be identifiers or string literals.");
}

function digest(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

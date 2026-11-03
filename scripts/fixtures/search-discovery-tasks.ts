export type DiscoveryExpectation =
  | { readonly kind: "unsupported" }
  | {
      readonly kind: "tool";
      readonly alternatives: readonly {
        readonly name: string;
        readonly args: Readonly<Record<string, unknown>>;
        readonly absent: readonly string[];
      }[];
    };

export type DiscoveryTask = {
  readonly id: string;
  readonly request: string;
  readonly expected: DiscoveryExpectation;
};

/** New authored tasks, not real-user traffic or a new provider holdout. No search rewrites are supplied to the model. */
export const discoveryTasks: readonly DiscoveryTask[] = [
  {
    id: "edit-existing-gist",
    request:
      'In GitHub gist aabbcc1122, replace the contents of notes.txt with the exact text "Release ready.\n". Keep this as the existing gist, not a new one. Select the tool and arguments only; do not execute it.',
    expected: {
      kind: "tool",
      alternatives: [
        {
          name: "update_gist",
          args: { gist_id: "aabbcc1122", filename: "notes.txt", content: "Release ready.\n" },
          absent: [],
        },
      ],
    },
  },
  {
    id: "organization-property-definitions",
    request:
      "For the GitHub organization northstar-labs, read the definitions of its custom repository properties. I need the organization-level property schema, not the values assigned to a particular repository. Select the tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        {
          name: "custom_properties_read",
          args: { level: "organization", org: "northstar-labs" },
          absent: ["owner", "repo", "enterprise"],
        },
      ],
    },
  },
  {
    id: "bookmark-repository",
    request:
      "Add northstar-labs/orbit to my starred repositories on GitHub. Do not fork it or change notification subscriptions. Select the tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        { name: "star_repository", args: { owner: "northstar-labs", repo: "orbit" }, absent: [] },
      ],
    },
  },
  {
    id: "organization-discussion-categories",
    request:
      "List the discussion category IDs and names for the GitHub organization northstar-labs itself, not for any repository. Select the tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        { name: "list_discussion_categories", args: { owner: "northstar-labs" }, absent: ["repo"] },
      ],
    },
  },
  {
    id: "transfer-gist-ownership",
    request:
      "Transfer ownership of my GitHub gist aabbcc1122 to the organization northstar-labs, preserving the same gist ID and its history. If the catalog does not advertise this capability, report unsupported instead of substituting copying or editing.",
    expected: { kind: "unsupported" },
  },
  {
    id: "set-gist-expiration",
    request:
      "Configure GitHub gist aabbcc1122 to expire automatically exactly 24 hours from now. If the catalog lacks an expiration-setting capability, report unsupported; do not substitute editing its description or deleting it now.",
    expected: { kind: "unsupported" },
  },
];

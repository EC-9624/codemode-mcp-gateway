import type { DiscoveryTask } from "../search-discovery-tasks.ts";

/** New authored requests over pinned public nondeveloper metadata, not real-user traffic or guaranteed model holdout. */
export const nativeTasks: readonly DiscoveryTask[] = [
  {
    id: "coordinate-address",
    request:
      "Find the street address for latitude 13.7563 and longitude 100.5018 using the maps catalog. I already have coordinates; do not search for businesses or convert an address to coordinates. Select a tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        {
          name: "maps_reverse_geocode",
          args: { latitude: 13.7563, longitude: 100.5018 },
          absent: [],
        },
      ],
    },
  },
  {
    id: "travel-matrix",
    request:
      "Using maps, request a single matrix of driving distances and travel times for every combination of origins Bangkok and Ayutthaya and destinations Pattaya and Hua Hin, in those orders. Do not request a single route. Select a tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        {
          name: "maps_distance_matrix",
          args: {
            origins: ["Bangkok", "Ayutthaya"],
            destinations: ["Pattaya", "Hua Hin"],
            mode: "driving",
          },
          absent: [],
        },
      ],
    },
  },
  {
    id: "taxi-reservation",
    request:
      "Find an advertised tool that reserves and pays for a taxi from Bangkok to Pattaya. If the catalog lacks booking/payment capabilities, submit unsupported after searching. Do not substitute directions or write scripts/workflows. Do not execute anything.",
    expected: { kind: "unsupported" },
  },
  {
    id: "thread-reply",
    request:
      "In Slack channel C_DEMO8, reply inside the existing thread whose parent timestamp is 1720000000.123456 with exactly: Approved for Friday. Do not create a new top-level channel message. Select a tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [
        {
          name: "slack_reply_to_thread",
          args: {
            channel_id: "C_DEMO8",
            thread_ts: "1720000000.123456",
            text: "Approved for Friday.",
          },
          absent: [],
        },
      ],
    },
  },
  {
    id: "person-profile",
    request:
      "Get the detailed Slack profile for the specific user U_DEMO7. I do not want the workspace-wide list of basic profiles. Select a tool and arguments only.",
    expected: {
      kind: "tool",
      alternatives: [{ name: "slack_get_user_profile", args: { user_id: "U_DEMO7" }, absent: [] }],
    },
  },
  {
    id: "scheduled-message",
    request:
      "Find a Slack tool that explicitly schedules the message Launch reminder for channel C_DEMO8 exactly 24 hours from now. If scheduling is not advertised, submit unsupported after searching. Do not post immediately, invent an argument, or substitute scripts/workflows. Do not execute anything.",
    expected: { kind: "unsupported" },
  },
];

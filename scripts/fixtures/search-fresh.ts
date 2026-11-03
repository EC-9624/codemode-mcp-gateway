import { type SearchScenario } from "./search-scenarios.ts";

/** New task families authored after the retrieval policy was frozen; do not tune that policy on these results. */
export const freshSearchScenarios = [
  {
    id: "publish-release-note",
    split: "validation",
    intent:
      "Publish an unpublished release note rather than read its draft or publication history.",
    tools: [
      {
        name: "editor.publishNote",
        description: "Publish an unpublished release note so readers can see it.",
        grade: 2,
        reason: "Makes the draft public.",
      },
      {
        name: "editor.readNote",
        description: "Read an unpublished release note draft without publishing it.",
        grade: 0,
        reason: "Does not publish.",
      },
      {
        name: "editor.publishHistory",
        description: "Read release note publication history; cannot publish a note.",
        grade: 0,
        reason: "Misleading name; read-only history.",
      },
    ],
    queries: [
      { kind: "literal", text: "publish release note" },
      { kind: "paraphrase", text: "make this release note visible to readers" },
      { kind: "typo", text: "publsih relase ntoe" },
      { kind: "morphology", text: "publish release notes" },
    ],
  },
  {
    id: "recover-backup-snapshot",
    split: "validation",
    intent: "Restore an archived backup snapshot, not inspect it or list backup history.",
    tools: [
      {
        name: "backups.recoverSnapshot",
        description: "Restore an archived backup snapshot into the active backup store.",
        grade: 2,
        reason: "Restores the snapshot.",
      },
      {
        name: "backups.readSnapshot",
        description: "Read archived backup snapshot metadata without restoring it.",
        grade: 0,
        reason: "Read only.",
      },
      {
        name: "backups.recoveryHistory",
        description: "List historical backup recovery events.",
        grade: 0,
        reason: "Lists past events.",
      },
    ],
    queries: [
      { kind: "literal", text: "restore archived backup snapshot" },
      { kind: "paraphrase", text: "bring this backup snapshot back into use" },
      { kind: "typo", text: "recvoer bakcup snaphsot" },
      { kind: "morphology", text: "recover archived backup snapshots" },
    ],
  },
  {
    id: "hold-ingestion-pipeline",
    split: "validation",
    intent: "Temporarily suspend an ingestion pipeline without destroying its configuration.",
    tools: [
      {
        name: "ingestion.suspendPipeline",
        description:
          "Suspend an active ingestion pipeline while preserving its configuration for resumption.",
        grade: 2,
        reason: "Temporarily suspends ingestion.",
      },
      {
        name: "ingestion.readPipeline",
        description: "Read ingestion pipeline configuration without changing execution.",
        grade: 0,
        reason: "Cannot suspend execution.",
      },
      {
        name: "ingestion.pauseHistory",
        description: "List historical ingestion pipeline suspension events.",
        grade: 0,
        reason: "Not an execution control.",
      },
    ],
    queries: [
      { kind: "literal", text: "suspend ingestion pipeline" },
      { kind: "paraphrase", text: "hold off the ingestion pipeline for now" },
      { kind: "typo", text: "suspned ingestoin pipelnie" },
      { kind: "morphology", text: "suspend ingestion pipelines" },
    ],
  },
  {
    id: "retry-export-job",
    split: "validation",
    intent:
      "Retry a failed export job, not inspect its logs or download an already completed export.",
    tools: [
      {
        name: "exports.replayJob",
        description: "Replay a failed export job using its original input parameters.",
        grade: 2,
        reason: "Re-executes the failed export.",
      },
      {
        name: "exports.readJobLog",
        description: "Read failed export job logs without replaying the job.",
        grade: 0,
        reason: "Inspection only.",
      },
      {
        name: "exports.downloadResult",
        description: "Download a completed export result. Cannot retry failed jobs.",
        grade: 0,
        reason: "Downloads existing output.",
      },
    ],
    queries: [
      { kind: "literal", text: "retry failed export job" },
      { kind: "paraphrase", text: "send the failed export job again" },
      { kind: "typo", text: "replai failde exprot job" },
      { kind: "morphology", text: "replay failed export jobs" },
    ],
  },
  {
    id: "inspect-current-stock",
    split: "validation",
    intent:
      "Read the current warehouse stock quantity for an item, not historical movements or retention policies.",
    tools: [
      {
        name: "warehouse.lookupItem",
        description: "Find an item's current warehouse inventory stock quantity.",
        grade: 2,
        reason: "Returns current inventory.",
      },
      {
        name: "warehouse.readPolicy",
        description: "Read warehouse inventory retention policies, not current quantities.",
        grade: 0,
        reason: "Policy text is not stock data.",
      },
      {
        name: "warehouse.itemAudit",
        description: "Read historical warehouse item movement audit events.",
        grade: 0,
        reason: "History is not current inventory.",
      },
    ],
    queries: [
      { kind: "literal", text: "find current warehouse inventory quantity" },
      { kind: "paraphrase", text: "how much stock is left for this item" },
      { kind: "typo", text: "lookpu currnet warehuose stock" },
      { kind: "morphology", text: "find current stock quantities for items" },
    ],
  },
  {
    id: "resolve-dns-name",
    split: "validation",
    intent: "Resolve a hostname to DNS addresses, not read DNS troubleshooting documentation.",
    tools: [
      {
        name: "dns.resolveHost",
        description: "Resolve a hostname to its current DNS addresses.",
        grade: 2,
        reason: "Performs name resolution.",
      },
      {
        name: "dns.readGuide",
        description: "Read troubleshooting documentation about hostname DNS address resolution.",
        grade: 0,
        reason: "Does not perform resolution.",
      },
    ],
    queries: [
      { kind: "literal", text: "resolve hostname to DNS addresses" },
      { kind: "paraphrase", text: "which network address does this hostname point to" },
      { kind: "typo", text: "resovle hostnmae" },
      { kind: "morphology", text: "resolve hostnames" },
    ],
  },
  {
    id: "patch-routing-destination",
    split: "validation",
    intent:
      "Change an existing traffic route's forwarding destination rather than inspect its current settings.",
    tools: [
      {
        name: "routing.patchDestination",
        description: "Update an existing traffic route's forwarding destination.",
        grade: 2,
        reason: "Modifies the destination.",
      },
      {
        name: "routing.readDestination",
        description: "Read traffic routing forwarding destinations without changing configuration.",
        grade: 0,
        reason: "Read-only inspection.",
      },
    ],
    queries: [
      { kind: "literal", text: "update routing forwarding destination" },
      { kind: "paraphrase", text: "modify where this traffic route forwards requests" },
      { kind: "typo", text: "ptach rountig destinatoin" },
      { kind: "morphology", text: "patch routing destinations" },
    ],
  },
  {
    id: "reimburse-duplicate-charge",
    split: "validation",
    intent: "Refund a duplicate settled charge, not just inspect whether it was duplicated.",
    tools: [
      {
        name: "settlement.reimburse",
        description: "Refund a duplicate settled charge to its original funding source.",
        grade: 2,
        reason: "Returns the duplicate charge.",
      },
      {
        name: "settlement.readCharge",
        description: "Read duplicate settled charge details without refunding any money.",
        grade: 0,
        reason: "Cannot refund.",
      },
    ],
    queries: [
      { kind: "literal", text: "refund duplicate settled charge" },
      { kind: "paraphrase", text: "give the money back for this duplicate charge" },
      { kind: "typo", text: "reimbures duplciate chrage" },
      { kind: "morphology", text: "reimburse duplicate charges" },
    ],
  },
  {
    id: "unsupported-erase-encryption-key",
    split: "validation",
    intent: "Erase an encryption key; no key-deletion tool exists in this catalog.",
    tools: [
      {
        name: "encryption.readKey",
        description: "Read encryption key metadata. Cannot erase or delete keys.",
        grade: 0,
        reason: "Inspection only.",
      },
    ],
    queries: [
      { kind: "literal", text: "erase encryption key" },
      { kind: "paraphrase", text: "destroy the encryption key permanently" },
      { kind: "typo", text: "dlete encryptoin key" },
      { kind: "morphology", text: "erase encryption keys" },
    ],
  },
  {
    id: "unsupported-wallet-transfer",
    split: "validation",
    intent: "Move funds between wallets; balance inspection does not transfer funds.",
    tools: [
      {
        name: "wallets.readBalance",
        description:
          "Read wallet balances and transfer history. Cannot move funds between wallets.",
        grade: 0,
        reason: "No funds movement capability.",
      },
    ],
    queries: [
      { kind: "literal", text: "transfer funds between wallets" },
      { kind: "paraphrase", text: "move money from one wallet to another" },
      { kind: "typo", text: "trasnfer walelt funds" },
      { kind: "morphology", text: "transfer wallet balances" },
    ],
  },
  {
    id: "unsupported-contract-translation",
    split: "validation",
    intent: "Translate a legal contract; a contract reader cannot translate languages.",
    tools: [
      {
        name: "contracts.readText",
        description: "Read legal contract text and language metadata. Cannot translate contracts.",
        grade: 0,
        reason: "No translation capability.",
      },
    ],
    queries: [
      { kind: "literal", text: "translate legal contract to German" },
      { kind: "paraphrase", text: "write this agreement in another language" },
      { kind: "typo", text: "transalte legla contrcat" },
      { kind: "morphology", text: "translate contracts" },
    ],
  },
  {
    id: "unsupported-provision-vm",
    split: "validation",
    intent: "Provision a new virtual machine; metadata inspection cannot create one.",
    tools: [
      {
        name: "compute.inspectMachine",
        description:
          "Inspect virtual machine inventory. Cannot create or provision new virtual machines.",
        grade: 0,
        reason: "No provisioning capability.",
      },
    ],
    queries: [
      { kind: "literal", text: "create a new virtual machine" },
      { kind: "paraphrase", text: "spin up another server instance" },
      { kind: "typo", text: "craete virutal machnie" },
      { kind: "morphology", text: "provision virtual machines" },
    ],
  },
] satisfies readonly SearchScenario[];

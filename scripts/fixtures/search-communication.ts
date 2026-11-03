import { type SearchScenario } from "./search-scenarios.ts";

/** Separate synthetic validation for communication subject evidence; never tune the policy on these labels. */
export const communicationSearchScenarios = [
  {
    id: "clinical-observation",
    split: "validation",
    intent: "Record a private clinical note, not create an appointment or inspect old notes.",
    tools: [
      {
        name: "clinic.scribe",
        description: "Record a private clinical observation note",
        grade: 2,
        reason: "Records the requested note.",
      },
      {
        name: "clinic.readObservations",
        description: "Read historical private clinical observation notes",
        grade: 0,
        reason: "Read only.",
      },
      {
        name: "appointments.createVisit",
        description: "Create an appointment",
        grade: 0,
        reason: "Creates an unrelated object.",
      },
    ],
    queries: [
      { kind: "literal", text: "write a private clinical observation note" },
      { kind: "paraphrase", text: "leave a private clinical note" },
      { kind: "morphology", text: "write private observation notes" },
    ],
  },
  {
    id: "review-feedback",
    split: "validation",
    intent: "Compose a public review comment, not create an event.",
    tools: [
      {
        name: "reviews.compose",
        description: "Compose a public review comment",
        grade: 2,
        reason: "Creates the feedback.",
      },
      {
        name: "reviews.inspectFeedback",
        description: "Read public review comment history",
        grade: 0,
        reason: "History only.",
      },
      {
        name: "webinars.createEvent",
        description: "Create an event",
        grade: 0,
        reason: "Does not create review feedback.",
      },
    ],
    queries: [
      { kind: "literal", text: "write a public review comment" },
      { kind: "paraphrase", text: "leave a public comment on the review" },
      { kind: "morphology", text: "write public review comments" },
    ],
  },
  {
    id: "shift-handoff",
    split: "validation",
    intent: "Capture an internal handoff annotation, not open a new work shift.",
    tools: [
      {
        name: "handoff.capture",
        description: "Capture an internal handoff annotation",
        grade: 2,
        reason: "Records the handoff annotation.",
      },
      {
        name: "handoff.readAnnotations",
        description: "Read internal handoff annotations",
        grade: 0,
        reason: "Cannot record new annotations.",
      },
      {
        name: "shifts.createShift",
        description: "Create a work shift",
        grade: 0,
        reason: "Unrelated object.",
      },
    ],
    queries: [
      { kind: "literal", text: "write an internal handoff annotation" },
      { kind: "paraphrase", text: "leave a staff-only handoff annotation" },
      { kind: "morphology", text: "write internal handoff annotations" },
    ],
  },
  {
    id: "maintenance-log",
    split: "validation",
    intent: "Transcribe a maintenance note rather than create a maintenance configuration.",
    tools: [
      {
        name: "maintenance.transcribe",
        description: "Transcribe an internal maintenance note",
        grade: 2,
        reason: "Creates the requested communication.",
      },
      {
        name: "maintenance.inspectLog",
        description: "Read internal maintenance notes",
        grade: 0,
        reason: "Cannot add a note.",
      },
      {
        name: "equipment.createConfiguration",
        description: "Create an equipment configuration",
        grade: 0,
        reason: "Unrelated mutation.",
      },
    ],
    queries: [
      { kind: "literal", text: "write an internal maintenance note" },
      { kind: "paraphrase", text: "leave a private maintenance comment" },
      { kind: "morphology", text: "write internal maintenance notes" },
    ],
  },
  {
    id: "unsupported-diagnostic-note",
    split: "validation",
    intent: "Write a diagnosis note; this catalog only reads existing diagnosis notes.",
    tools: [
      {
        name: "diagnostics.readDiagnosis",
        description: "Read private diagnosis notes without creating notes",
        grade: 0,
        reason: "No diagnosis-note writer.",
      },
    ],
    queries: [
      { kind: "literal", text: "write a private diagnosis note" },
      { kind: "paraphrase", text: "leave a private diagnosis comment" },
      { kind: "morphology", text: "write private diagnosis notes" },
    ],
  },
  {
    id: "unsupported-fax-dispatch",
    split: "validation",
    intent: "Send a fax message; this catalog has fax history but no fax sender.",
    tools: [
      {
        name: "fax.readHistory",
        description: "Read fax message dispatch history; cannot send a fax",
        grade: 0,
        reason: "No fax-sending capability.",
      },
    ],
    queries: [
      { kind: "literal", text: "send a fax message" },
      { kind: "paraphrase", text: "send this message by fax" },
      { kind: "morphology", text: "send fax messages" },
    ],
  },
] satisfies readonly SearchScenario[];

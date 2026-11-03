export type SearchScenario = {
  id: string;
  split: "development" | "validation";
  intent: string;
  tools: readonly { name: string; description: string; grade: 0 | 1 | 2; reason: string }[];
  queries: readonly {
    kind:
      | "literal"
      | "paraphrase"
      | "typo"
      | "morphology"
      | "abbreviation"
      | "unicode"
      | "ambiguous";
    text: string;
  }[];
};

/** Frozen before executing this suite; hashes catalog.ts + search.ts + bm25.ts, in that order. */
export const referenceRankerSha256 =
  "a2dde97fd7846b02c1bbc7e7ba3a2ce9bbfd618cc6cd6a62b0ba53db2ad2d912";

/** Intent labels are authored here, not inferred from query tokens or the ranker's output. */
export const searchScenarios = [
  {
    id: "stop-subscription",
    split: "development",
    intent:
      "Stop future charges by canceling a subscription, without deleting the customer or refunding past payments.",
    tools: [
      {
        name: "subscriptions.cancel",
        description:
          "Cancel an active subscription at the end of its billing period. Stops future renewal charges.",
        grade: 2,
        reason: "Performs cancellation without erasing the customer.",
      },
      {
        name: "subscriptions.refund",
        description:
          "Refund a past subscription payment made from prepaid workspace credit. Cannot refund cards or cancel future subscription charges.",
        grade: 0,
        reason: "Returns prepaid credit; does not stop renewal or refund cards.",
      },
      {
        name: "subscriptions.deleteCustomer",
        description: "Delete the customer profile and its stored contact details.",
        grade: 0,
        reason: "Erases a different entity.",
      },
    ],
    queries: [
      { kind: "literal", text: "cancel subscription" },
      { kind: "paraphrase", text: "stop billing me next month" },
      { kind: "ambiguous", text: "end my plan but keep my account" },
      { kind: "typo", text: "cnacel subscripton" },
      { kind: "morphology", text: "cancel active subscriptions" },
    ],
  },
  {
    id: "refund-card",
    split: "development",
    intent: "Return a settled card charge to its original payment method.",
    tools: [
      {
        name: "cards.refundCharge",
        description: "Refund a settled card charge to the original payment method.",
        grade: 2,
        reason: "Moves money back for a settled charge.",
      },
      {
        name: "cards.voidAuthorization",
        description:
          "Void an unsettled card authorization before capture. Cannot refund settled charges.",
        grade: 0,
        reason: "Only handles unsettled authorizations.",
      },
      {
        name: "cards.refundStatus",
        description: "Read the status of an existing card refund; does not issue a refund.",
        grade: 0,
        reason: "Inspection is not a refund action.",
      },
    ],
    queries: [
      { kind: "literal", text: "refund settled card charge" },
      { kind: "paraphrase", text: "give the customer their money back on the same card" },
      { kind: "abbreviation", text: "refund captured CC payment" },
      { kind: "typo", text: "refnud crad charge" },
      { kind: "morphology", text: "refund settled charges" },
    ],
  },
  {
    id: "pause-campaign",
    split: "development",
    intent: "Temporarily stop a marketing campaign without deleting its content.",
    tools: [
      {
        name: "campaigns.pause",
        description:
          "Pause an active marketing campaign. Preserve content and recipients for later resumption.",
        grade: 2,
        reason: "Temporarily stops the campaign.",
      },
      {
        name: "campaigns.delete",
        description: "Permanently delete a marketing campaign and its content.",
        grade: 0,
        reason: "Deletion is permanent.",
      },
      {
        name: "campaigns.pauseHistory",
        description: "List historical pause events for marketing campaigns; read only.",
        grade: 0,
        reason: "History cannot stop sending.",
      },
    ],
    queries: [
      { kind: "literal", text: "pause marketing campaign" },
      { kind: "paraphrase", text: "hold off sending the promotion until tomorrow" },
      { kind: "ambiguous", text: "stop the campaign for now without removing it" },
      { kind: "typo", text: "pasue campagin" },
      { kind: "morphology", text: "pause campaigns" },
    ],
  },
  {
    id: "restore-page",
    split: "development",
    intent: "Make an archived knowledge page active again.",
    tools: [
      {
        name: "knowledge.restorePage",
        description: "Restore an archived knowledge page so it becomes active again.",
        grade: 2,
        reason: "Reverses archival.",
      },
      {
        name: "knowledge.archivePage",
        description: "Archive an active knowledge page. This hides it from normal browsing.",
        grade: 0,
        reason: "Performs the opposite state transition.",
      },
      {
        name: "knowledge.readArchivedPage",
        description: "Read an archived page without restoring it.",
        grade: 0,
        reason: "Reading does not reactivate it.",
      },
    ],
    queries: [
      { kind: "literal", text: "restore archived page" },
      { kind: "paraphrase", text: "bring the old wiki article back into use" },
      { kind: "ambiguous", text: "unhide the archived knowledge page" },
      { kind: "typo", text: "restroe archvied page" },
      { kind: "morphology", text: "restore archived pages" },
    ],
  },
  {
    id: "invite-member",
    split: "development",
    intent: "Invite a new teammate to join a workspace.",
    tools: [
      {
        name: "membership.invite",
        description: "Invite a new member to a workspace by email address.",
        grade: 2,
        reason: "Creates a workspace invitation.",
      },
      {
        name: "membership.listInvites",
        description: "List pending workspace invitations without sending any.",
        grade: 0,
        reason: "Lists existing invitations only.",
      },
      {
        name: "membership.remove",
        description: "Remove an existing member from a workspace.",
        grade: 0,
        reason: "Removes rather than invites.",
      },
    ],
    queries: [
      { kind: "literal", text: "invite workspace member" },
      { kind: "paraphrase", text: "let my new teammate join our team space" },
      { kind: "ambiguous", text: "send a workspace invitation to a colleague" },
      { kind: "typo", text: "invte worksapce memebr" },
      { kind: "morphology", text: "invite workspace members" },
    ],
  },
  {
    id: "revoke-sessions",
    split: "development",
    intent: "End a user's active sign-in sessions while preserving their account.",
    tools: [
      {
        name: "identity.revokeSessions",
        description:
          "Revoke active sign-in sessions for a user, including SSO sessions. Preserve the account.",
        grade: 2,
        reason: "Ends sessions without deleting the account.",
      },
      {
        name: "identity.listSessions",
        description: "List active sign-in sessions without revoking them.",
        grade: 0,
        reason: "Read-only inspection.",
      },
      {
        name: "identity.deleteAccount",
        description: "Permanently delete a user account and its profile.",
        grade: 0,
        reason: "More destructive than ending sessions.",
      },
    ],
    queries: [
      { kind: "literal", text: "revoke active sign-in sessions" },
      { kind: "paraphrase", text: "log this person out everywhere but keep their account" },
      { kind: "abbreviation", text: "end SSO sessions for a user" },
      { kind: "typo", text: "revkoe sesssions" },
      { kind: "morphology", text: "revoke active user sessions" },
    ],
  },
  {
    id: "reschedule-meeting",
    split: "development",
    intent: "Move an existing calendar meeting to a different time, not cancel it.",
    tools: [
      {
        name: "meetings.reschedule",
        description: "Reschedule an existing calendar meeting to a new start and end time.",
        grade: 2,
        reason: "Dedicated meeting-time change.",
      },
      {
        name: "meetings.updateEvent",
        description: "Update calendar event properties, including start and end times.",
        grade: 1,
        reason: "Generic update can also change meeting time.",
      },
      {
        name: "meetings.cancel",
        description: "Cancel an existing calendar meeting and notify attendees.",
        grade: 0,
        reason: "Cancels instead of moving it.",
      },
    ],
    queries: [
      { kind: "literal", text: "reschedule calendar meeting" },
      { kind: "paraphrase", text: "move my appointment from morning to afternoon" },
      { kind: "ambiguous", text: "change the meeting time" },
      { kind: "typo", text: "rescedule meetng" },
      { kind: "morphology", text: "reschedule meetings" },
    ],
  },
  {
    id: "find-availability",
    split: "development",
    intent: "Find a time when all meeting participants are free without creating an event.",
    tools: [
      {
        name: "availability.findCommonSlot",
        description: "Find free meeting times shared by all attendees using calendar availability.",
        grade: 2,
        reason: "Computes a common free slot.",
      },
      {
        name: "availability.createEvent",
        description:
          "Create a calendar event at a supplied time; does not check attendees' availability.",
        grade: 0,
        reason: "Writes an event without finding a slot.",
      },
      {
        name: "availability.readHoliday",
        description: "Read public holiday dates for a country.",
        grade: 0,
        reason: "Does not check participant calendars.",
      },
    ],
    queries: [
      { kind: "literal", text: "find free meeting times for attendees" },
      { kind: "paraphrase", text: "when can everyone get together" },
      { kind: "abbreviation", text: "check calendar free/busy for the group" },
      { kind: "typo", text: "find availablity slot" },
      { kind: "morphology", text: "find a free time shared by all attendees" },
    ],
  },
  {
    id: "rotate-token",
    split: "development",
    intent: "Replace a service account's secret token with a newly generated token.",
    tools: [
      {
        name: "secrets.rotateToken",
        description:
          "Rotate a service account API token: generate a replacement and revoke the old token.",
        grade: 2,
        reason: "Replaces the credential.",
      },
      {
        name: "secrets.readTokenMetadata",
        description: "Read API token metadata and rotation history without changing credentials.",
        grade: 0,
        reason: "Cannot rotate credentials.",
      },
      {
        name: "secrets.resetUserPassword",
        description: "Reset the login password for a human user account.",
        grade: 0,
        reason: "Wrong credential and principal type.",
      },
    ],
    queries: [
      { kind: "literal", text: "rotate service account token" },
      { kind: "paraphrase", text: "replace the machine credential and invalidate the old one" },
      { kind: "abbreviation", text: "rotate API key for service account" },
      { kind: "typo", text: "roatte sevice toekn" },
      { kind: "morphology", text: "rotate service account tokens" },
    ],
  },
  {
    id: "retry-delivery",
    split: "development",
    intent: "Retry a failed webhook delivery, without creating a subscription.",
    tools: [
      {
        name: "webhooks.retryDelivery",
        description: "Retry a failed webhook delivery by resending the original payload.",
        grade: 2,
        reason: "Replays the failed delivery.",
      },
      {
        name: "webhooks.deliveryHistory",
        description: "Inspect failed webhook delivery history. Read-only; cannot retry deliveries.",
        grade: 0,
        reason: "Cannot perform the retry.",
      },
      {
        name: "webhooks.subscribe",
        description: "Create a webhook subscription for future events.",
        grade: 0,
        reason: "Does not resend an existing event.",
      },
    ],
    queries: [
      { kind: "literal", text: "retry failed webhook delivery" },
      { kind: "paraphrase", text: "send that failed callback again" },
      { kind: "ambiguous", text: "replay the undelivered webhook payload" },
      { kind: "typo", text: "rety webhok delivry" },
      { kind: "morphology", text: "retry failed deliveries" },
    ],
  },
  {
    id: "find-cafe",
    split: "validation",
    intent: "Find a nearby café rather than retrieve news or dictionary entries.",
    tools: [
      {
        name: "places.findCafe",
        description: "Find a café nearby using coordinates and a distance radius.",
        grade: 2,
        reason: "Searches physical café locations.",
      },
      {
        name: "places.cafeNews",
        description: "Read news articles about café businesses; does not locate nearby places.",
        grade: 0,
        reason: "News is not a location search.",
      },
      {
        name: "places.defineCafe",
        description: "Read the dictionary definition and etymology of café.",
        grade: 0,
        reason: "Definition is not a physical place.",
      },
    ],
    queries: [
      { kind: "literal", text: "find café nearby" },
      { kind: "paraphrase", text: "where can I get a coffee near me" },
      { kind: "unicode", text: "cafe\u0301 nearby" },
      { kind: "typo", text: "cafee nerby" },
      { kind: "morphology", text: "cafés nearby" },
    ],
  },
  {
    id: "export-csv",
    split: "validation",
    intent: "Download an analytics report as CSV, not as PDF or an image.",
    tools: [
      {
        name: "analytics.exportCsv",
        description: "Export an analytics report as CSV tabular data for download.",
        grade: 2,
        reason: "Produces the requested file format.",
      },
      {
        name: "analytics.exportPdf",
        description: "Export an analytics report as a PDF document. Cannot produce CSV data.",
        grade: 0,
        reason: "Wrong format despite mentioning CSV.",
      },
      {
        name: "analytics.previewChart",
        description: "Preview an analytics chart as a PNG image.",
        grade: 0,
        reason: "Image is not tabular export.",
      },
    ],
    queries: [
      { kind: "literal", text: "export analytics report CSV" },
      { kind: "paraphrase", text: "download the numbers as a spreadsheet-friendly text file" },
      { kind: "abbreviation", text: "get report in .csv" },
      { kind: "typo", text: "exprot reprt csv" },
      { kind: "morphology", text: "export reports as CSV" },
    ],
  },
  {
    id: "rollback-production",
    split: "validation",
    intent: "Roll back the production release, not staging or an uncommitted source edit.",
    tools: [
      {
        name: "deployments.rollbackProduction",
        description: "Roll back the production release to the last healthy version.",
        grade: 2,
        reason: "Correct operation and environment.",
      },
      {
        name: "deployments.rollbackStaging",
        description: "Roll back a staging release. Cannot change production.",
        grade: 0,
        reason: "Wrong environment.",
      },
      {
        name: "deployments.productionHistory",
        description: "List production release history and rollback events; read only.",
        grade: 0,
        reason: "History cannot roll back a release.",
      },
    ],
    queries: [
      { kind: "literal", text: "roll back production release" },
      { kind: "paraphrase", text: "put the live site back on the previous working version" },
      { kind: "abbreviation", text: "rollback prod deploy" },
      { kind: "typo", text: "rolback prodution relase" },
      { kind: "morphology", text: "roll back production releases" },
    ],
  },
  {
    id: "revoke-folder-access",
    split: "validation",
    intent: "Remove someone's access to a shared folder without deleting its files.",
    tools: [
      {
        name: "folders.revokeCollaborator",
        description:
          "Revoke a collaborator's access to a shared folder. Preserve the folder and files.",
        grade: 2,
        reason: "Removes folder permissions only.",
      },
      {
        name: "folders.delete",
        description: "Delete a shared folder and every file inside it.",
        grade: 0,
        reason: "Destructive content deletion is not requested.",
      },
      {
        name: "folders.listCollaborators",
        description: "List collaborators and their access to a shared folder.",
        grade: 0,
        reason: "Does not change access.",
      },
    ],
    queries: [
      { kind: "literal", text: "revoke collaborator access to shared folder" },
      {
        kind: "paraphrase",
        text: "stop Alex opening this directory but leave the documents alone",
      },
      { kind: "ambiguous", text: "remove this person from the shared folder" },
      { kind: "typo", text: "revok foldr acces" },
      { kind: "morphology", text: "revoke collaborators from folders" },
    ],
  },
  {
    id: "overdue-invoices",
    split: "validation",
    intent: "Find current invoices whose due dates have passed and which remain unpaid.",
    tools: [
      {
        name: "invoices.listOverdue",
        description: "List current overdue invoices that remain unpaid after their due date.",
        grade: 2,
        reason: "Applies both due-date and unpaid filters.",
      },
      {
        name: "invoices.query",
        description: "Query current invoices using payment status and due date filters.",
        grade: 1,
        reason: "General filtering can find overdue unpaid invoices.",
      },
      {
        name: "invoices.listPaid",
        description: "List paid invoices, including invoices paid after their due date.",
        grade: 0,
        reason: "Already paid invoices are excluded by intent.",
      },
    ],
    queries: [
      { kind: "literal", text: "list overdue unpaid invoices" },
      { kind: "paraphrase", text: "which bills should have been paid by now but haven't" },
      { kind: "ambiguous", text: "show late outstanding bills" },
      { kind: "typo", text: "overdu unpiad invoces" },
      { kind: "morphology", text: "find an overdue invoice" },
    ],
  },
  {
    id: "internal-ticket-note",
    split: "validation",
    intent: "Add a private internal note to a support ticket, not a reply visible to the customer.",
    tools: [
      {
        name: "tickets.addInternalNote",
        description:
          "Add a private internal note to a support ticket. Not visible to the customer.",
        grade: 2,
        reason: "Correct visibility boundary.",
      },
      {
        name: "tickets.replyCustomer",
        description: "Send a public support ticket reply visible to the customer.",
        grade: 0,
        reason: "Wrong audience.",
      },
      {
        name: "tickets.readNotes",
        description: "Read existing internal support ticket notes; cannot add a note.",
        grade: 0,
        reason: "Read-only inspection.",
      },
    ],
    queries: [
      { kind: "literal", text: "add private internal ticket note" },
      { kind: "paraphrase", text: "leave a comment for coworkers that the requester cannot see" },
      { kind: "ambiguous", text: "write a staff-only note on the support case" },
      { kind: "typo", text: "add internl tickt ntoe" },
      { kind: "morphology", text: "add internal notes to tickets" },
    ],
  },
  {
    id: "vacation-reply",
    split: "validation",
    intent: "Configure a mailbox's automatic out-of-office response.",
    tools: [
      {
        name: "mail.setVacationReply",
        description: "Configure an automatic out-of-office vacation reply for a mailbox.",
        grade: 2,
        reason: "Sets an automatic responder.",
      },
      {
        name: "mail.sendReply",
        description: "Send a one-time manual email reply to a message.",
        grade: 0,
        reason: "Not an automatic mailbox rule.",
      },
      {
        name: "mail.readVacationReply",
        description: "Read the current out-of-office reply settings without changing them.",
        grade: 0,
        reason: "Cannot configure the responder.",
      },
    ],
    queries: [
      { kind: "literal", text: "configure automatic vacation reply" },
      { kind: "paraphrase", text: "tell people I'm away whenever they email me" },
      { kind: "abbreviation", text: "set OOO auto response" },
      { kind: "typo", text: "set vacaton autmatic repply" },
      { kind: "morphology", text: "configure vacation replies" },
    ],
  },
  {
    id: "find-code-symbol",
    split: "validation",
    intent: "Locate function or class definitions in repository source code.",
    tools: [
      {
        name: "source.findSymbol",
        description: "Find function and class symbol definitions in repository source code.",
        grade: 2,
        reason: "Searches code definitions.",
      },
      {
        name: "source.searchIssues",
        description: "Search repository issue titles and descriptions for code symbol mentions.",
        grade: 0,
        reason: "Issue mentions are not source definitions.",
      },
      {
        name: "source.listFiles",
        description: "List repository file paths without reading source code definitions.",
        grade: 0,
        reason: "File names alone do not locate symbols.",
      },
    ],
    queries: [
      { kind: "literal", text: "find source code symbol definitions" },
      { kind: "paraphrase", text: "where is this function declared in the repo" },
      { kind: "abbreviation", text: "locate fn definition in src" },
      { kind: "typo", text: "find symobl defintion" },
      { kind: "morphology", text: "find a class definition" },
    ],
  },
  {
    id: "merge-contacts",
    split: "validation",
    intent:
      "Combine two duplicate contact records into a single contact, preserving their details.",
    tools: [
      {
        name: "contacts.merge",
        description:
          "Merge duplicate contact records into one contact, preserving their combined details.",
        grade: 2,
        reason: "Combines contacts without discarding details.",
      },
      {
        name: "contacts.delete",
        description: "Delete a contact record and discard its details.",
        grade: 0,
        reason: "Loses data instead of combining.",
      },
      {
        name: "contacts.findDuplicates",
        description: "Find duplicate contacts without merging or modifying any records.",
        grade: 0,
        reason: "Detection is not the requested merge.",
      },
    ],
    queries: [
      { kind: "literal", text: "merge duplicate contacts" },
      { kind: "paraphrase", text: "combine these two address book entries without losing details" },
      { kind: "ambiguous", text: "make these duplicate people records into one contact" },
      { kind: "typo", text: "merg duplcate contatcs" },
      { kind: "morphology", text: "merge a duplicate contact" },
    ],
  },
  {
    id: "cancel-sync-run",
    split: "validation",
    intent: "Stop one currently running synchronization job without disabling its future schedule.",
    tools: [
      {
        name: "sync.cancelRun",
        description:
          "Cancel a currently running synchronization job. Leave future schedules enabled.",
        grade: 2,
        reason: "Stops the current run only.",
      },
      {
        name: "sync.disableSchedule",
        description:
          "Disable future synchronization schedules; does not stop a currently running job.",
        grade: 0,
        reason: "Wrong lifetime boundary.",
      },
      {
        name: "sync.runStatus",
        description: "Read the status of a running synchronization job without canceling it.",
        grade: 0,
        reason: "Read-only status cannot stop a run.",
      },
    ],
    queries: [
      { kind: "literal", text: "cancel running synchronization job" },
      { kind: "paraphrase", text: "stop this sync now but let tomorrow's scheduled one happen" },
      { kind: "ambiguous", text: "abort just the current sync run" },
      { kind: "typo", text: "cnacel runing syncronization" },
      { kind: "morphology", text: "cancel running synchronization jobs" },
    ],
  },
  {
    id: "unsupported-delete-invoice",
    split: "development",
    intent:
      "Permanently delete a paid invoice; the catalog deliberately provides no invoice-deletion capability.",
    tools: [
      {
        name: "ledger.readPaidInvoice",
        description:
          "Read a paid invoice and its retention policy. Paid invoices cannot be deleted with this read-only tool.",
        grade: 0,
        reason: "Mentions deletion but cannot perform it.",
      },
    ],
    queries: [
      { kind: "literal", text: "delete paid invoice" },
      { kind: "paraphrase", text: "erase the bill that was already settled" },
      { kind: "ambiguous", text: "remove the paid billing record permanently" },
      { kind: "typo", text: "dlete piad invoce" },
      { kind: "morphology", text: "delete paid invoices" },
    ],
  },
  {
    id: "unsupported-bank-transfer",
    split: "development",
    intent: "Initiate a bank transfer to an unrelated beneficiary; refunds cannot do this.",
    tools: [
      {
        name: "banking.readTransfer",
        description:
          "Read bank transfer status and beneficiary details. Cannot initiate transfers.",
        grade: 0,
        reason: "Read-only transfer inspection.",
      },
    ],
    queries: [
      { kind: "literal", text: "initiate bank transfer to beneficiary" },
      { kind: "paraphrase", text: "wire money to a different bank account" },
      { kind: "abbreviation", text: "send ACH payment to another beneficiary" },
      { kind: "typo", text: "initate bnak trasnfer" },
      { kind: "morphology", text: "initiate bank transfers" },
    ],
  },
  {
    id: "unsupported-book-flight",
    split: "validation",
    intent: "Buy a flight ticket, not create a calendar event or read an itinerary.",
    tools: [
      {
        name: "travel.readFlight",
        description:
          "Read an existing flight itinerary and booking reference. Cannot purchase tickets.",
        grade: 0,
        reason: "No booking capability.",
      },
    ],
    queries: [
      { kind: "literal", text: "book a flight ticket" },
      { kind: "paraphrase", text: "buy me a seat on tomorrow's plane" },
      { kind: "ambiguous", text: "purchase a flight reservation" },
      { kind: "typo", text: "bok fligth tiket" },
      { kind: "morphology", text: "book flight tickets" },
    ],
  },
  {
    id: "unsupported-unlock-door",
    split: "validation",
    intent:
      "Unlock a physical office door; folder permissions and identity sessions do not control physical locks.",
    tools: [
      {
        name: "facilities.readDoorLog",
        description: "Read office door unlock audit events. Cannot control a physical door lock.",
        grade: 0,
        reason: "Audit events do not actuate a lock.",
      },
    ],
    queries: [
      { kind: "literal", text: "unlock office door" },
      { kind: "paraphrase", text: "let me through the building entrance" },
      { kind: "ambiguous", text: "open the physical office lock" },
      { kind: "typo", text: "unlok ofice dor" },
      { kind: "morphology", text: "unlock office doors" },
    ],
  },
  {
    id: "unsupported-translate-message",
    split: "validation",
    intent:
      "Translate message content into another language; the catalog can read and send messages but cannot translate.",
    tools: [
      {
        name: "messages.read",
        description:
          "Read message text and its detected language. Does not translate message content.",
        grade: 0,
        reason: "Language metadata is not translation.",
      },
    ],
    queries: [
      { kind: "literal", text: "translate message to French" },
      { kind: "paraphrase", text: "say this chat text in another language" },
      { kind: "unicode", text: "traduire ce message en français" },
      { kind: "typo", text: "transalte mesage" },
      { kind: "morphology", text: "translate messages" },
    ],
  },
] satisfies readonly SearchScenario[];

export type SearchStressTool = { name: string; description: string };

/** Background copies are always non-actionable; never duplicate a relevant tool as an unlabeled negative. */
export function createStressTools(
  toolCount: number,
  competition: boolean,
  scenarios: readonly SearchScenario[] = searchScenarios,
): SearchStressTool[] {
  const core = scenarios.flatMap((scenario) =>
    scenario.tools.map((tool) => ({ name: tool.name, description: tool.description })),
  );

  if (toolCount < core.length)
    throw new Error(`Stress catalog needs at least ${core.length} tools.`);

  const background = Array.from({ length: toolCount - core.length }, (_, index) => {
    const scenario = scenarios[index % scenarios.length];

    if (scenario === undefined) throw new Error("Stress scenario selection failed.");

    const seed = scenario.tools[0];

    if (seed === undefined) throw new Error("Stress scenarios need at least one tool.");

    if (competition) {
      return {
        name: `archive${index}.${seed.name}`,
        description: `Read historical help text about this task: ${scenario.intent} Returns prose documentation only, not live business records. Cannot execute actions or return current operational data. Archive partition ${index}.`,
      };
    }

    return {
      name: `museum${index}.readSpecimen`,
      description: `Read geological mineral specimen measurements, excavation coordinates, and catalog provenance from museum collection ${index}. No business operations or current business records.`,
    };
  });

  // Place background tools first so insertion-order ties do not automatically favor judged targets.
  return [...background, ...core];
}

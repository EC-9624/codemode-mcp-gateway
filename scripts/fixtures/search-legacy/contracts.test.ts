import { describe, expect, expectTypeOf, test } from "bun:test";
import { CodeExecutor, ToolResult } from "@codemode-mcp-gateway/codemode";
import { createDiscoveryTools, type ToolSearchPage } from "@codemode-mcp-gateway/mcp";
import { ToolCatalog } from "./catalog.ts";

describe("ToolCatalog", () => {
  test("describes tools without invoking or exposing their implementations", () => {
    let calls = 0;

    const definition = {
      description: "List customer invoices",
      inputSchema: { type: "object", properties: { customerId: { type: "string" } } },
      privateDetails: "Private adapter configuration",
      execute: () => {
        calls += 1;

        return ToolResult.success([]);
      },
    };

    const catalog = ToolCatalog.create({ listInvoices: definition });

    const expected = {
      name: "listInvoices",
      description: "List customer invoices",
      inputSchema: definition.inputSchema,
    };

    expect(catalog.describe("listInvoices")).toEqual(expected);
    expect(catalog.search("invoices")).toEqual([expected]);
    expect(catalog.search("adapter")).toEqual([]);
    expect(catalog.search("customerId")).toEqual([]);
    expect(calls).toBe(0);
  });

  test("ranks distinct case-insensitive query terms with stable ties", () => {
    const catalog = ToolCatalog.create({
      listInvoices: { description: "List invoices", execute: () => ToolResult.success() },
      customerInvoices: {
        description: "Read customer invoices",
        execute: () => ToolResult.success(),
      },
      customerProfiles: {
        description: "Read customer profiles",
        execute: () => ToolResult.success(),
      },
      sendEmail: { description: "Send a message", execute: () => ToolResult.success() },
    });

    const matches = catalog.search("  CUSTOMER invoices customer ");

    expect(matches.map((tool) => tool.name)).toEqual([
      "customerInvoices",
      "listInvoices",
      "customerProfiles",
    ]);
    expect(catalog.search("customer invoices")).toEqual(matches);
  });

  test("ranks a rare intent term above common description terms", () => {
    const catalog = ToolCatalog.create({
      general: { description: "workspace record", execute: () => ToolResult.success() },
      events: { description: "webhook", execute: () => ToolResult.success() },
      alpha: { description: "workspace record", execute: () => ToolResult.success() },
      bravo: { description: "workspace record", execute: () => ToolResult.success() },
      charlie: { description: "workspace record", execute: () => ToolResult.success() },
      delta: { description: "workspace record", execute: () => ToolResult.success() },
    });

    expect(catalog.search("workspace record webhook")[0]?.name).toBe("events");
  });

  test("normalizes description length instead of favoring an earlier verbose match", () => {
    const catalog = ToolCatalog.create({
      verbose: {
        description: "Rotate credentials " + "unrelated details ".repeat(40),
        execute: () => ToolResult.success(),
      },
      concise: { description: "Rotate credentials", execute: () => ToolResult.success() },
    });

    expect(catalog.search("rotate credentials").map((tool) => tool.name)).toEqual([
      "concise",
      "verbose",
    ]);
  });

  test("uses term frequency when matching descriptions have the same length", () => {
    const catalog = ToolCatalog.create({
      first: { description: "rotate idle idle idle", execute: () => ToolResult.success() },
      second: { description: "rotate rotate idle idle", execute: () => ToolResult.success() },
    });

    expect(catalog.search("rotate").map((tool) => tool.name)).toEqual(["second", "first"]);
  });

  test("saturates repeated terms rather than letting keyword stuffing overwhelm a precise match", () => {
    const catalog = ToolCatalog.create({
      repeated: { description: "invoices ".repeat(100), execute: () => ToolResult.success() },
      precise: { description: "overdue invoices", execute: () => ToolResult.success() },
      other: { description: "invoices", execute: () => ToolResult.success() },
    });

    expect(catalog.search("overdue invoices")[0]?.name).toBe("precise");
  });

  test("keeps catalog insertion order when relevance scores tie", () => {
    const catalog = ToolCatalog.create({
      second: { description: "Read records", execute: () => ToolResult.success() },
      first: { description: "Read records", execute: () => ToolResult.success() },
    });

    expect(catalog.search("records").map((tool) => tool.name)).toEqual(["second", "first"]);
  });

  test("does not promote short conversational substrings in unrelated tool names", () => {
    const catalog = ToolCatalog.create({
      "membership.deleteCustomer": {
        description: "Delete a workspace member profile",
        execute: () => ToolResult.success(),
      },
      "billing.pauseRenewal": {
        description: "Stop automatic billing at the next renewal",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("please stop billing me at the next renewal")[0]?.name).toBe(
      "billing.pauseRenewal",
    );
    expect(catalog.search("me").map((tool) => tool.name)).toEqual(["membership.deleteCustomer"]);
  });

  test("retains negation terms and exact names made of conversational words", () => {
    const catalog = ToolCatalog.create({
      erase: { description: "Delete all data", execute: () => ToolResult.success() },
      keep: { description: "Do not delete data", execute: () => ToolResult.success() },
      me: { description: "Describe the current identity", execute: () => ToolResult.success() },
    });

    expect(catalog.search("not").map((tool) => tool.name)).toEqual(["keep"]);
    expect(catalog.search("me")[0]?.name).toBe("me");
  });

  test("recovers bounded misspellings of name tokens without invoking tools", () => {
    let calls = 0;

    const catalog = ToolCatalog.create({
      "publishing.publishArticle": {
        description: "Publish an article",
        execute: () => {
          calls += 1;

          return ToolResult.success();
        },
      },
      "publishing.readArticle": {
        description: "Read an article",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("publsih articel")[0]?.name).toBe("publishing.publishArticle");
    expect(calls).toBe(0);
  });

  test("does not correct exact known words or alphanumeric identifiers", () => {
    const catalog = ToolCatalog.create({
      "storage.createNotebook": {
        description: "Create a notebook",
        execute: () => ToolResult.success(),
      },
      "shipping.readCrate": {
        description: "Read a crate record",
        execute: () => ToolResult.success(),
      },
      "storage.fetchS3Key": {
        description: "Inspect an object",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("crate")[0]?.name).toBe("shipping.readCrate");
    expect(catalog.search("s3keys")).toEqual([]);
    expect(catalog.search("ax")).toEqual([]);
  });

  test("prefers a primary action over a history reader with the same action in its name", () => {
    const catalog = ToolCatalog.create({
      "automation.pauseHistory": {
        description: "Read historical workflow pause events. Cannot pause a workflow.",
        execute: () => ToolResult.success(),
      },
      "automation.pauseFlow": {
        description: "Pause an active workflow",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("hold off workflow")[0]?.name).toBe("automation.pauseFlow");
    expect(catalog.search("automation.pauseHistory")[0]?.name).toBe("automation.pauseHistory");
  });

  test("does not promote an explicitly negated action", () => {
    const catalog = ToolCatalog.create({
      deleteRecords: {
        description: "Delete records permanently",
        execute: () => ToolResult.success(),
      },
      readRecords: {
        description: "Read records; do not delete them",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read records without deleting them")[0]?.name).toBe("readRecords");
  });

  test("does not manufacture a write capability from typo-only matches to read tools", () => {
    const catalog = ToolCatalog.create({
      "secrets.readToken": {
        description: "Read a service token. Cannot rotate tokens.",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("roatte toekn")).toEqual([]);
    expect(catalog.search("rotate token").map((tool) => tool.name)).toEqual(["secrets.readToken"]);
  });

  test.each(["fetch", "read"])(
    "ranks specific entity evidence above generic %s name matches",
    (verb) => {
      const catalog = ToolCatalog.create({
        "audit.queryEvents": {
          description: "Query audit events",
          execute: () => ToolResult.success(),
        },
        "audit.readEvents": {
          description: "Read audit events",
          execute: () => ToolResult.success(),
        },
        "imaging.exportSpectrogram": {
          description: "Export a spectrogram in binary format",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(`${verb} spectrogram`)[0]?.name).toBe("imaging.exportSpectrogram");
    },
  );

  test("does not infer an unknown operation from corrected entity words alone", () => {
    const catalog = ToolCatalog.create({
      "warehouse.readInventory": {
        description: "Read inventory item quantities",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("zap inventroy itemm")).toEqual([]);
    expect(catalog.search("zap inventory").map((tool) => tool.name)).toEqual([
      "warehouse.readInventory",
    ]);
  });

  test("retains related read-name preference when no specific query group matches a name", () => {
    const catalog = ToolCatalog.create({
      "imaging.audit": {
        description: "Read fluxogram fluxogram",
        execute: () => ToolResult.success(),
      },
      "imaging.search": {
        description: "Find a fluxogram " + "with details ".repeat(20),
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("get fluxogram")[0]?.name).toBe("imaging.search");
  });

  test("recovers fully corrected custom operations without requiring a known operation category", () => {
    const catalog = ToolCatalog.create({
      "math.compileFormula": {
        description: "Compile a formula",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("compiel formual").map((tool) => tool.name)).toEqual([
      "math.compileFormula",
    ]);
  });

  test("treats removing a principal from a group as revocation rather than account deletion", () => {
    const catalog = ToolCatalog.create({
      "identity.deleteReviewer": {
        description: "Delete a reviewer account permanently",
        execute: () => ToolResult.success(),
      },
      "groups.removeMember": {
        description: "Remove a reviewer from a project group without deleting the account",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("remove reviewer from project group")[0]?.name).toBe(
      "groups.removeMember",
    );
  });

  test("recognizes a membership-removal tool as an action for explicit revocation requests", () => {
    const catalog = ToolCatalog.create({
      "groups.readMember": {
        description: "Read member access records",
        execute: () => ToolResult.success(),
      },
      "groups.removeMember": {
        description: "Remove a member from a project group",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("revoke member access")[0]?.name).toBe("groups.removeMember");
  });

  test("does not confuse removing access with deleting access audit logs", () => {
    const catalog = ToolCatalog.create({
      "access.deleteAuditLogs": {
        description: "Delete access audit logs without changing permissions",
        execute: () => ToolResult.success(),
      },
      "access.removeGrant": {
        description: "Remove an operator's access to a project",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("remove operator access")[0]?.name).toBe("access.removeGrant");
    expect(catalog.search("remove access audit logs without changing permissions")[0]?.name).toBe(
      "access.deleteAuditLogs",
    );
  });

  test("keeps a negated permission removal distinct from a requested content deletion", () => {
    const catalog = ToolCatalog.create({
      "projects.revokePermissions": {
        description: "Revoke project membership permissions",
        execute: () => ToolResult.success(),
      },
      "profiles.deleteOld": {
        description: "Delete an old profile record",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("do not remove project membership; delete the old profile")[0]?.name,
    ).toBe("profiles.deleteOld");
  });

  test("does not let a later action clause change a content-removal object", () => {
    const catalog = ToolCatalog.create({
      "folders.removeFolder": {
        description: "Remove a folder and its contents",
        execute: () => ToolResult.success(),
      },
      "permissions.revokeAccess": {
        description: "Revoke folder access",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("remove the folder and then revoke access")[0]?.name).toBe(
      "folders.removeFolder",
    );
  });

  test("does not turn permission nouns or instructions in a read tool into a mutation", () => {
    const catalog = ToolCatalog.create({
      "access.removeGrant": {
        description: "Remove an operator's project access",
        execute: () => ToolResult.success(),
      },
      "access.readGrant": {
        description:
          "Read operator access metadata and instructions for removing project permissions",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read operator access")[0]?.name).toBe("access.readGrant");
  });

  test("prefers a dedicated rescheduler for a calendar time change", () => {
    const catalog = ToolCatalog.create({
      "appointments.updateDetails": {
        description: "Update appointment properties, including title, start time, and description",
        execute: () => ToolResult.success(),
      },
      "visits.rescheduleAppointment": {
        description: "Reschedule an appointment to a new start time",
        execute: () => ToolResult.success(),
      },
      "archive.rescheduleAppointment": {
        description: "Read historical appointment changes; cannot reschedule an appointment",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog
        .search("change appointment start time")
        .slice(0, 2)
        .map((tool) => tool.name),
    ).toEqual(["visits.rescheduleAppointment", "appointments.updateDetails"]);
    expect(catalog.search("change appointment title and start time")[0]?.name).toBe(
      "appointments.updateDetails",
    );
  });

  test("recognizes narrow time setters without classifying all date updates as rescheduling", () => {
    const catalog = ToolCatalog.create({
      "appointments.updateDetails": {
        description: "Update appointment properties, including title and start time",
        execute: () => ToolResult.success(),
      },
      "visits.updateAppointmentTime": {
        description: "Update an appointment start time",
        execute: () => ToolResult.success(),
      },
      "finance.updateInvoice": {
        description: "Update an invoice due date",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reschedule appointment")[0]?.name).toBe("visits.updateAppointmentTime");
    expect(catalog.search("change invoice due date")[0]?.name).toBe("finance.updateInvoice");
  });

  test("expands deployment shorthand without confusing production with staging", () => {
    const catalog = ToolCatalog.create({
      "fleet.inspectStaging": {
        description: "Inspect a staging deployment. Cannot deploy to prod environment.",
        execute: () => ToolResult.success(),
      },
      "fleet.inspectProduction": {
        description: "Inspect the production deployment",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("inspect prod deploy")[0]?.name).toBe("fleet.inspectProduction");
    expect(catalog.search("inspect staging deployment")[0]?.name).toBe("fleet.inspectStaging");
  });

  test("expands paired source-code shorthand rather than preferring a glossary definition", () => {
    const catalog = ToolCatalog.create({
      "glossary.findDefinition": {
        description: "Find a glossary definition",
        execute: () => ToolResult.success(),
      },
      "source.findFunction": {
        description: "Find a function definition in repository source code",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("find fn definition in src")[0]?.name).toBe("source.findFunction");
  });

  test("indexes technical shorthand from public metadata without expanding product-field prod", () => {
    const catalog = ToolCatalog.create({
      "catalog.prod": {
        description: "Read product catalog entries",
        execute: () => ToolResult.success(),
      },
      "releases.deployProd": {
        description: "Inspect prod deployment",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("production deployment").map((tool) => tool.name)).toEqual([
      "releases.deployProd",
    ]);
    expect(catalog.search("production").map((tool) => tool.name)).toEqual(["releases.deployProd"]);
    expect(catalog.describe("releases.deployProd")).toEqual({
      name: "releases.deployProd",
      description: "Inspect prod deployment",
    });
    expect(catalog.search("catalog.prod")[0]?.name).toBe("catalog.prod");
  });

  test("indexes fn/src metadata only when its software context is explicit", () => {
    const catalog = ToolCatalog.create({
      "symbols.inspectFn": {
        description: "Read fn definitions in a src module",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("function source").map((tool) => tool.name)).toEqual([
      "symbols.inspectFn",
    ]);
  });

  test.each(["fn", "src"])("does not expand bare %s into software terminology", (query) => {
    const catalog = ToolCatalog.create({
      "source.inspectFunction": {
        description: "Inspect a program function in source code",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)).toEqual([]);
  });

  test("does not interpret opaque finance FN codes as program functions", () => {
    const catalog = ToolCatalog.create({
      "ledger.readFn": {
        description: "Read a finance FN code",
        execute: () => ToolResult.success(),
      },
      "source.findFunction": {
        description: "Find a function in repository source code",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("function").map((tool) => tool.name)).toEqual(["source.findFunction"]);
    expect(catalog.search("fn").map((tool) => tool.name)).toEqual(["ledger.readFn"]);
  });

  test("does not interpret an image src attribute as repository source code", () => {
    const catalog = ToolCatalog.create({
      "images.readSrc": {
        description: "Read the image src attribute",
        execute: () => ToolResult.success(),
      },
      "repository.readSource": {
        description: "Read repository source code",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("image src").map((tool) => tool.name)).toEqual(["images.readSrc"]);
    expect(catalog.search("source code").map((tool) => tool.name)).toEqual([
      "repository.readSource",
    ]);
  });

  test("does not resolve an opaque action using abbreviation-only entity matches", () => {
    const catalog = ToolCatalog.create({
      "source.inspectFunction": {
        description: "Inspect function definitions in repository source code",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("zap fn src")).toEqual([]);
    expect(catalog.search("fn src").map((tool) => tool.name)).toEqual(["source.inspectFunction"]);
  });

  test("writes a private comment through a creator rather than history or a misleading public name", () => {
    const catalog = ToolCatalog.create({
      "cases.writePrivateCommentHistory": {
        description: "Read private comment history; cannot write private comments.",
        execute: () => ToolResult.success(),
      },
      "cases.addPrivateComment": {
        description: "Add a public customer-visible comment, not a private note.",
        execute: () => ToolResult.success(),
      },
      "cases.addMemo": {
        description: "Add a private internal comment to a ticket",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write a staff-only comment")[0]?.name).toBe("cases.addMemo");
    expect(catalog.search("wrte a privaet commnet")[0]?.name).toBe("cases.addMemo");
    expect(catalog.search("cases.writePrivateCommentHistory")[0]?.name).toBe(
      "cases.writePrivateCommentHistory",
    );
  });

  test("does not let an unrelated creator outrank a communication tool with an unfamiliar action verb", () => {
    const catalog = ToolCatalog.create({
      "calendar.createEvent": {
        description: "Create an event",
        execute: () => ToolResult.success(),
      },
      "annotations.capture": {
        description: "Capture a private annotation in the notebook",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write a private annotation")[0]?.name).toBe("annotations.capture");
    expect(catalog.search("calendar.createEvent")[0]?.name).toBe("calendar.createEvent");
  });

  test("keeps a subject-matching reader ahead of unrelated writers without claiming it can write", () => {
    const catalog = ToolCatalog.create({
      "calendar.createEvent": {
        description: "Create an event",
        execute: () => ToolResult.success(),
      },
      "notebook.readAnnotations": {
        description: "Read annotations without creating them",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write an annotation").map((tool) => tool.name)).toEqual([
      "notebook.readAnnotations",
      "calendar.createEvent",
    ]);
  });

  test("retains operation priority between communication tools that both match the subject", () => {
    const catalog = ToolCatalog.create({
      "annotations.readNotebookAnnotationHistory": {
        description: "Read notebook annotation history",
        execute: () => ToolResult.success(),
      },
      "annotations.add": { description: "Add an annotation", execute: () => ToolResult.success() },
    });

    expect(catalog.search("write a notebook annotation")[0]?.name).toBe("annotations.add");
  });

  test.each(["reply", "response"])(
    "does not let incidental topic words override a %s-configuration operation",
    (noun) => {
      const catalog = ToolCatalog.create({
        "records.scheduledCommunication": {
          description: `Read scheduled ${noun} history`,
          execute: () => ToolResult.success(),
        },
        "messaging.setPolicy": {
          description: "Set unattended reply rules",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(`configure scheduled ${noun}`)[0]?.name).toBe("messaging.setPolicy");
    },
  );

  test("prefers reading private history over creating another private comment", () => {
    const catalog = ToolCatalog.create({
      "notes.writePrivateComment": {
        description: "Add a private comment to a ticket",
        execute: () => ToolResult.success(),
      },
      "notes.inspectHistory": {
        description: "Read private comment history; cannot write private comments.",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read private comment history")[0]?.name).toBe("notes.inspectHistory");
    expect(
      catalog.search("read private comment history without creating new private comments")[0]?.name,
    ).toBe("notes.inspectHistory");
  });

  test("does not use an instructional topic as a declared private audience", () => {
    const catalog = ToolCatalog.create({
      "notes.readPrivateCommentHistoryGuide": {
        description: "Read a guide about private comment history",
        execute: () => ToolResult.success(),
      },
      "notes.inspectHistory": {
        description: "Read private comment history",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read private comment history")[0]?.name).toBe("notes.inspectHistory");
  });

  test("keeps private notes and public replies distinct", () => {
    const catalog = ToolCatalog.create({
      "cases.createNote": {
        description: "Add a private internal note to a case",
        execute: () => ToolResult.success(),
      },
      "cases.sendReply": {
        description:
          "Send a public reply visible to the customer. Does not create private comments.",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write a public reply")[0]?.name).toBe("cases.sendReply");
    expect(catalog.search("write a private note")[0]?.name).toBe("cases.createNote");
  });

  test("does not prefer an executable public action over the requested private audience", () => {
    const catalog = ToolCatalog.create({
      "cases.writePrivateNote": {
        description: "Add a public note visible to the customer",
        execute: () => ToolResult.success(),
      },
      "cases.readInternalNotes": {
        description: "Read internal notes",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write an internal note")[0]?.name).toBe("cases.readInternalNotes");
  });

  test("respects a negated private audience instead of counting the denied adjective", () => {
    const catalog = ToolCatalog.create({
      "cases.addInternalComment": {
        description: "Add a private internal comment",
        execute: () => ToolResult.success(),
      },
      "cases.addComment": {
        description: "Add a public comment, not a private note",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write a comment, not a private note")[0]?.name).toBe("cases.addComment");
  });

  test("does not guess one audience when both public and private notes are requested", () => {
    const catalog = ToolCatalog.create({
      readPublicNotes: { description: "Read public notes", execute: () => ToolResult.success() },
      readPrivateNotes: { description: "Read private notes", execute: () => ToolResult.success() },
    });

    expect(catalog.search("read public and private notes").map((tool) => tool.name)).toEqual([
      "readPublicNotes",
      "readPrivateNotes",
    ]);
  });

  test("does not interpret a private key as an internal communication audience", () => {
    const catalog = ToolCatalog.create({
      "vault.readPrivateKey": {
        description: "Read private key material",
        execute: () => ToolResult.success(),
      },
      "notes.inspectPrivateNote": {
        description: "Read private note history",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read private key")[0]?.name).toBe("vault.readPrivateKey");
  });

  test("treats writing an existing comment as editing rather than creating a new note", () => {
    const catalog = ToolCatalog.create({
      "cases.addPrivateNote": {
        description: "Add a private note",
        execute: () => ToolResult.success(),
      },
      "cases.updateComment": {
        description: "Update an existing private comment",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write an existing private comment")[0]?.name).toBe(
      "cases.updateComment",
    );
  });

  test("keeps an explicit reply draft separate from sending a public reply", () => {
    const catalog = ToolCatalog.create({
      "mail.sendPublicReply": {
        description: "Send a public reply",
        execute: () => ToolResult.success(),
      },
      "mail.createReplyDraft": {
        description: "Create a public reply draft without sending it",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("write a draft public reply")[0]?.name).toBe("mail.createReplyDraft");
    expect(catalog.search("write a public reply")[0]?.name).toBe("mail.sendPublicReply");
  });

  test("does not treat leave-request comments as an instruction to create comments", () => {
    const catalog = ToolCatalog.create({
      "leave.addComment": {
        description: "Add a comment to a leave request",
        execute: () => ToolResult.success(),
      },
      "leave.readComments": {
        description: "Read leave-request comments",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read leave-request comments")[0]?.name).toBe("leave.readComments");
  });

  test("prefers hostname resolution data over documentation mentioning the requested address", () => {
    const catalog = ToolCatalog.create({
      "network.readDomainGuide": {
        description: "Read documentation about domain names, IP addresses, and DNS resolution",
        execute: () => ToolResult.success(),
      },
      "network.lookup": {
        description: "Resolve a domain name into IP address records",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("which IP address is associated with this domain")[0]?.name).toBe(
      "network.lookup",
    );
    expect(catalog.search("read domain lookup guide")[0]?.name).toBe("network.readDomainGuide");
    expect(catalog.search("network.readDomainGuide")[0]?.name).toBe("network.readDomainGuide");
  });

  test("does not demote requested instructions because their topic mentions a mutation", () => {
    const catalog = ToolCatalog.create({
      "jobs.remove": {
        description: "Delete a scheduled task",
        execute: () => ToolResult.success(),
      },
      "jobs.readInstructions": {
        description: "Read instructions for deleting scheduled tasks",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read instructions for deleting scheduled tasks")[0]?.name).toBe(
      "jobs.readInstructions",
    );
    expect(catalog.search("delete a scheduled task")[0]?.name).toBe("jobs.remove");
  });

  test("keeps editing documentation distinct from reading instructions", () => {
    const catalog = ToolCatalog.create({
      "manuals.readGuide": {
        description: "Read a maintenance guide",
        execute: () => ToolResult.success(),
      },
      "manuals.updateGuide": {
        description: "Update a maintenance guide page",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("update maintenance guide")[0]?.name).toBe("manuals.updateGuide");
  });

  test("does not classify data with ancillary guides as documentation-only output", () => {
    const catalog = ToolCatalog.create({
      "guides.readStationGuide": {
        description: "Read a guide about station measurements",
        execute: () => ToolResult.success(),
      },
      "guides.readStation": {
        description: "Read station measurements and a troubleshooting guide",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("current station measurements")[0]?.name).toBe("guides.readStation");
  });

  test("does not classify documentation-file metadata as instructions", () => {
    const catalog = ToolCatalog.create({
      "files.readMetadata": {
        description: "Read documentation file permissions",
        execute: () => ToolResult.success(),
      },
      "files.readDocs": {
        description: "Read documentation about file permissions",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("documentation file permissions")[0]?.name).toBe("files.readMetadata");
  });

  test("does not treat negated documentation as a request for a guide", () => {
    const catalog = ToolCatalog.create({
      "balances.readGuide": {
        description: "Read documentation about current account balances",
        execute: () => ToolResult.success(),
      },
      "balances.fetch": {
        description: "Fetch the current account balance",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("current account balance, not documentation")[0]?.name).toBe(
      "balances.fetch",
    );
  });

  test("does not treat manual as a documentation object in an operational backup request", () => {
    const catalog = ToolCatalog.create({
      "backup.readManual": {
        description: "Read a manual about backup execution",
        execute: () => ToolResult.success(),
      },
      "backup.run": { description: "Run a manual backup", execute: () => ToolResult.success() },
    });

    expect(catalog.search("run manual backup")[0]?.name).toBe("backup.run");
    expect(catalog.search("backup manual")[0]?.name).toBe("backup.readManual");
  });

  test("does not classify guide-star coordinates as documentation output", () => {
    const catalog = ToolCatalog.create({
      "astronomy.readTutorial": {
        description: "Read a tutorial about guide-star coordinates",
        execute: () => ToolResult.success(),
      },
      "astronomy.locate": {
        description: "Read guide-star coordinates",
        execute: () => ToolResult.success(),
      },
      "sky.inspect": {
        description: "Read general sky coordinates",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("guide-star coordinates")[0]?.name).toBe("astronomy.locate");
  });

  test.each(["asset anomaly score", "asset anomaly scores"])(
    "prefers a complete primary declaration over a generic entity name for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "assets.listAssets": {
          description: "List asset identifiers and owner profiles",
          execute: () => ToolResult.success(),
        },
        "signals.estimate": {
          description: "Compute an asset anomaly score from sensor readings",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("signals.estimate");
      expect(catalog.search("assets.listAssets")[0]?.name).toBe("assets.listAssets");
    },
  );

  test("does not count links and later prediction descriptions as a reader's primary output", () => {
    const catalog = ToolCatalog.create({
      "sensors.failureRisk": {
        description:
          "Read sensor profiles with links to failure risk reports. The reports predict sensor failure risk.",
        execute: () => ToolResult.success(),
      },
      "sensors.listSensors": {
        description: "List sensor profiles",
        execute: () => ToolResult.success(),
      },
      "telemetry.estimate": {
        description: "Estimate sensor failure risk from recent measurements",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("sensor failure risk").map((tool) => tool.name)).toEqual([
      "telemetry.estimate",
      "sensors.failureRisk",
      "sensors.listSensors",
    ]);
  });

  test("does not count an explicitly denied diagnostic output as primary evidence", () => {
    const catalog = ToolCatalog.create({
      "hosts.latencyDiagnosis": {
        description: "Read host metadata; cannot produce a host latency diagnosis",
        execute: () => ToolResult.success(),
      },
      "probes.analyze": {
        description: "Produce a host latency diagnosis from trace samples",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("host latency diagnosis")[0]?.name).toBe("probes.analyze");
  });

  test("retains explicit profile/list requests and single-entity name preferences", () => {
    const catalog = ToolCatalog.create({
      "assets.listAssets": {
        description: "List asset profiles",
        execute: () => ToolResult.success(),
      },
      "signals.estimate": {
        description: "Compute an asset anomaly score using a list of asset profiles",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("list asset profiles")[0]?.name).toBe("assets.listAssets");
    expect(catalog.search("asset profiles")[0]?.name).toBe("assets.listAssets");
    expect(catalog.search("asset")[0]?.name).toBe("assets.listAssets");
  });

  test.each(["project artifacts", "project pending artifacts"])(
    "preserves useful named readers for %s when a generic record mentions related objects",
    (query) => {
      const catalog = ToolCatalog.create({
        "projects.listProjects": {
          description: "List project profiles with associated artifact identifiers",
          execute: () => ToolResult.success(),
        },
        "projectArtifacts.listPending": {
          description: "List pending artifacts",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("projectArtifacts.listPending");
    },
  );

  test.each([
    "inform senders I am unavailable each time mail arrives",
    "configure auto inbox responder",
    "configure OOO mailbox responder",
    "automatically answer incoming email when unavailable",
  ])(
    "configures a standing mailbox rule rather than a generic update or one-off reply for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "dates.updateAppointment": {
          description: "Update appointment properties",
          execute: () => ToolResult.success(),
        },
        "inbox.sendOnce": {
          description: "Send a single manual email response",
          execute: () => ToolResult.success(),
        },
        "inbox.inspectResponder": {
          description: "Read the current automatic absence response settings for an inbox",
          execute: () => ToolResult.success(),
        },
        "inbox.configureResponder": {
          description: "Configure automatic absence replies for an inbox",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("inbox.configureResponder");
    },
  );

  test("keeps reading automatic-reply settings distinct from configuring them", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "inbox.inspectResponder": {
        description: "Read the current automatic absence response settings for an inbox",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read automatic inbox replies")[0]?.name).toBe("inbox.inspectResponder");
    expect(
      catalog.search("read inbox responder settings; do not configure automatic replies")[0]?.name,
    ).toBe("inbox.inspectResponder");
  });

  test("keeps a one-time absence reply separate from a standing rule", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "inbox.sendOnce": {
        description: "Send a single manual email response",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("send a single absence response by email")[0]?.name).toBe(
      "inbox.sendOnce",
    );
    expect(catalog.search("send an OOO reply just once")[0]?.name).toBe("inbox.sendOnce");
  });

  test("does not interpret HTTP auto-response headers as a mailbox rule", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "http.configureResponse": {
        description: "Set HTTP response headers",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("configure HTTP auto response headers")[0]?.name).toBe(
      "http.configureResponse",
    );
  });

  test("does not expand a calendar OOO status into mail-reply terminology", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "calendar.setStatus": {
        description: "Set calendar absence status",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("calendar OOO status")[0]?.name).toBe("calendar.setStatus");
  });

  test("does not configure an automatic reply when the request is for instructions", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "inbox.readGuide": {
        description: "Read instructions for configuring automatic inbox replies",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("read instructions for configuring automatic inbox replies")[0]?.name,
    ).toBe("inbox.readGuide");
    expect(catalog.search("inbox.configureResponder")[0]?.name).toBe("inbox.configureResponder");
  });

  test("does not confuse automatic mailbox archiving with an absence responder", () => {
    const catalog = ToolCatalog.create({
      "inbox.configureResponder": {
        description: "Configure automatic absence replies for an inbox",
        execute: () => ToolResult.success(),
      },
      "inbox.archive": {
        description: "Archive email messages",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("archive email whenever I am unavailable")[0]?.name).toBe(
      "inbox.archive",
    );
  });

  test.each([
    "stop Dana opening this directory but keep its files untouched",
    "prevent user Robin from reading the project folder without deleting files",
    "deny Morgan access to the shared folder",
    "block a teammate from viewing the workspace",
    "stop Lee reading this directory without deleting its contents",
  ])(
    "revokes scoped access rather than deleting content or canceling a process for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "jobs.cancelRun": {
          description: "Cancel a running import process",
          execute: () => ToolResult.success(),
        },
        "folders.deleteFolder": {
          description: "Delete folder contents and workspace documents",
          execute: () => ToolResult.success(),
        },
        "sessions.revoke": {
          description: "Revoke active login sessions",
          execute: () => ToolResult.success(),
        },
        "acl.closeGrant": {
          description: "Revoke a user's access to a folder or workspace",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("acl.closeGrant");
    },
  );

  test("retains process cancellation when a scanner is the actor reading files", () => {
    const catalog = ToolCatalog.create({
      "acl.closeGrant": {
        description: "Revoke a user's access to a folder",
        execute: () => ToolResult.success(),
      },
      "jobs.cancelScanner": {
        description: "Stop a scanner process from reading a directory",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("stop the scanner from reading this directory but keep files intact")[0]?.name,
    ).toBe("jobs.cancelScanner");
  });

  test("does not infer access prevention from a read request or a negated command", () => {
    const catalog = ToolCatalog.create({
      "acl.closeGrant": {
        description: "Revoke a user's access to a folder",
        execute: () => ToolResult.success(),
      },
      "directories.readGrants": {
        description: "Read directory access permissions",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show directory permissions without blocking user access")[0]?.name).toBe(
      "directories.readGrants",
    );
    expect(
      catalog.search("do not prevent a user opening a directory; show permissions")[0]?.name,
    ).toBe("directories.readGrants");
  });

  test("keeps access-prevention instructions separate from executing a permission change", () => {
    const catalog = ToolCatalog.create({
      "permissions.preventMember": {
        description: "Block a member from accessing a shared folder",
        execute: () => ToolResult.success(),
      },
      "permissions.readGuide": {
        description: "Read instructions for preventing user access to a directory",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read instructions for preventing directory access")[0]?.name).toBe(
      "permissions.readGuide",
    );
    expect(catalog.search("permissions.preventMember")[0]?.name).toBe("permissions.preventMember");
  });

  test("recognizes a primary blocking declaration rather than borrowing a different revoker's category", () => {
    const catalog = ToolCatalog.create({
      "folders.revokeAll": {
        description: "Revoke folder access for every collaborator",
        execute: () => ToolResult.success(),
      },
      "permissions.preventMember": {
        description: "Block a member from accessing a shared folder",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("prevent a member from accessing the folder")[0]?.name).toBe(
      "permissions.preventMember",
    );
  });

  test("does not globally equate identity-directory sessions with filesystem folders", () => {
    const catalog = ToolCatalog.create({
      "files.revoke": { description: "Revoke folder access", execute: () => ToolResult.success() },
      "identity.revoke": {
        description: "Revoke directory login sessions",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("directory login sessions").map((tool) => tool.name)).toEqual([
      "identity.revoke",
    ]);
  });

  test.each([
    "find coffee shops near here",
    "closest café to this location",
    "cafe close by",
    "locate cafés nearest to me",
    "nearby coffee",
    "cafe\u0301 near us",
    "coffee shops near the history museum",
    "look for coffee close by",
  ])(
    "finds physical café locations rather than generic data, news, definitions, or closure for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "records.getAccounts": {
          description: "Get account records",
          execute: () => ToolResult.success(),
        },
        "dictionary.readCoffeeDefinition": {
          description: "Read the definition and etymology of coffee",
          execute: () => ToolResult.success(),
        },
        "publication.readCafeNews": {
          description: "Read café news articles",
          execute: () => ToolResult.success(),
        },
        "commodity.readCoffeePrices": {
          description: "Read coffee futures prices from nearby exchanges",
          execute: () => ToolResult.success(),
        },
        "stores.closeCafe": {
          description: "Close a café venue account near local markets",
          execute: () => ToolResult.success(),
        },
        "geo.findCafe": {
          description: "Find a café nearby using coordinates and a distance radius",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("geo.findCafe");
    },
  );

  test.each([
    { query: "read café news near here", name: "publication.readCafeNews" },
    { query: "show coffee futures prices nearby", name: "commodity.readCoffeePrices" },
    { query: "read coffee definitions near me", name: "dictionary.readCoffeeDefinition" },
  ])(
    "does not reinterpret an informational coffee request as a place lookup: $query",
    ({ query, name }) => {
      const catalog = ToolCatalog.create({
        "geo.findCafe": {
          description: "Find a café nearby using coordinates",
          execute: () => ToolResult.success(),
        },
        "publication.readCafeNews": {
          description: "Read café news articles",
          execute: () => ToolResult.success(),
        },
        "commodity.readCoffeePrices": {
          description: "Read coffee futures prices",
          execute: () => ToolResult.success(),
        },
        "dictionary.readCoffeeDefinition": {
          description: "Read coffee definitions",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe(name);
    },
  );

  test("does not globally index café metadata as coffee or discard literal names", () => {
    const catalog = ToolCatalog.create({
      "geo.findCafe": {
        description: "Find a café nearby using coordinates",
        execute: () => ToolResult.success(),
      },
      "dictionary.readCoffeeDefinition": {
        description: "Read coffee definitions",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("coffee").map((tool) => tool.name)).toEqual([
      "dictionary.readCoffeeDefinition",
    ]);
    expect(catalog.search("dictionary.readCoffeeDefinition")[0]?.name).toBe(
      "dictionary.readCoffeeDefinition",
    );
  });

  test("does not turn a café creation request into nearby-place retrieval", () => {
    const catalog = ToolCatalog.create({
      "geo.findCafe": {
        description: "Find a café nearby using coordinates",
        execute: () => ToolResult.success(),
      },
      "places.registerCafe": {
        description: "Register a café venue",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("register a café nearby")[0]?.name).toBe("places.registerCafe");
  });

  test("does not expand an explicitly excluded nearby-café topic", () => {
    const catalog = ToolCatalog.create({
      "geo.findCafe": {
        description: "Find a café nearby using coordinates",
        execute: () => ToolResult.success(),
      },
      "coffee.readListings": {
        description: "Read coffee product listings",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("find nearby coffee listings but not cafes")[0]?.name).toBe(
      "coffee.readListings",
    );
  });

  test("does not equate a nonspatial close command with nearby", () => {
    const catalog = ToolCatalog.create({
      "geo.findCafe": {
        description: "Find a café nearby using coordinates",
        execute: () => ToolResult.success(),
      },
      "stores.closeCafe": {
        description: "Close a café account",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("close cafe account")[0]?.name).toBe("stores.closeCafe");
  });

  test("requires place evidence for new nearby aliases without dropping existing literal matches", () => {
    const catalog = ToolCatalog.create({
      "records.readAccounts": {
        description: "Read account records",
        execute: () => ToolResult.success(),
      },
      "events.readNearby": {
        description: "Read nearby event records",
        execute: () => ToolResult.success(),
      },
      "geo.findCafe": {
        description: "Find a café nearby using coordinates",
        execute: () => ToolResult.success(),
      },
    });

    const names = catalog.search("nearby coffee").map((tool) => tool.name);

    expect(names).toContain("geo.findCafe");
    expect(names).toContain("events.readNearby");
    expect(names).not.toContain("records.readAccounts");
    expect(catalog.search("read account records")[0]?.name).toBe("records.readAccounts");
  });

  test.each([
    {
      query: "list supplier bills that ought to have been settled already but have not",
      name: "collections.readLateBills",
    },
    {
      query: "bills that ought to have been settled already but have not",
      name: "collections.readLateBills",
    },
    { query: "invoices not yet paid", name: "statements.readUnpaidBills" },
    { query: "find invoices not yet paid after their due date", name: "collections.readLateBills" },
    {
      query: "show bills that weren’t paid after their due date",
      name: "collections.readLateBills",
    },
    {
      query: "show outstanding bills past the payment deadline",
      name: "collections.readLateBills",
    },
    { query: "show late unpaid bills", name: "collections.readLateBills" },
    { query: "show bills that have not yet been paid", name: "statements.readUnpaidBills" },
    { query: "find bills that aren't yet settled", name: "statements.readUnpaidBills" },
    { query: "list unpaid invoices", name: "statements.readUnpaidBills" },
    {
      query: "list all unpaid bills, including ones not yet due",
      name: "statements.readUnpaidBills",
    },
    { query: "unsettled bills", name: "statements.readUnpaidBills" },
    { query: "list bills already settled in full", name: "statements.readPaidBills" },
    { query: "show unpaid bills not yet due", name: "scheduled.readUpcomingBills" },
    {
      query: "show bills not paid by now that are due tomorrow",
      name: "scheduled.readUpcomingBills",
    },
  ])("distinguishes completion from deadline status for $query", ({ query, name }) => {
    const catalog = ToolCatalog.create({
      "statements.readPaidBills": {
        description: "Read bills paid in full",
        execute: () => ToolResult.success(),
      },
      "collections.readLateBills": {
        description: "Read overdue bills that remain unpaid after their due date",
        execute: () => ToolResult.success(),
      },
      "scheduled.readUpcomingBills": {
        description: "Read unpaid bills not yet due",
        execute: () => ToolResult.success(),
      },
      "statements.readUnpaidBills": {
        description: "Read all unpaid bills, including bills not yet due",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)[0]?.name).toBe(name);
  });

  test("keeps paid-after-deadline receipts distinct from currently unpaid overdue bills", () => {
    const catalog = ToolCatalog.create({
      "collections.readLateBills": {
        description: "Read overdue unpaid bills",
        execute: () => ToolResult.success(),
      },
      "statements.readPaidBills": {
        description: "Read paid bills",
        execute: () => ToolResult.success(),
      },
      "receipts.readLatePaidBills": {
        description: "Read bills paid after their due date",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show bills paid after the due date")[0]?.name).toBe(
      "receipts.readLatePaidBills",
    );
  });

  test("does not choose one completion state when both paid and unpaid bills are requested", () => {
    const catalog = ToolCatalog.create({
      "bills.listPaid": { description: "Read paid bills", execute: () => ToolResult.success() },
      "bills.listUnpaid": { description: "Read unpaid bills", execute: () => ToolResult.success() },
      "bills.listPaidAndUnpaid": {
        description: "Read all bill records",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("list paid and unpaid bills")[0]?.name).toBe("bills.listPaidAndUnpaid");
  });

  test("does not treat partially paid bills as a fully completed payment request", () => {
    const catalog = ToolCatalog.create({
      "bills.readPaid": {
        description: "Read bills paid in full",
        execute: () => ToolResult.success(),
      },
      "bills.readPartiallyPaid": {
        description: "Read partially paid bills with remaining balances",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show partially paid bills")[0]?.name).toBe("bills.readPartiallyPaid");
  });

  test("does not interpret unpaid leave as invoice completion", () => {
    const catalog = ToolCatalog.create({
      "statements.readUnpaidBills": {
        description: "Read unpaid bills",
        execute: () => ToolResult.success(),
      },
      "leave.readUnpaid": {
        description: "Read unpaid leave balances",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show unpaid leave")[0]?.name).toBe("leave.readUnpaid");
  });

  test("does not turn a payment-state mutation into a read request", () => {
    const catalog = ToolCatalog.create({
      "bills.readUnpaid": { description: "Read unpaid bills", execute: () => ToolResult.success() },
      "bills.markUnpaid": {
        description: "Update bill payment status to unpaid",
        execute: () => ToolResult.success(),
      },
      "bills.deleteUnpaid": {
        description: "Delete an unpaid bill record",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("mark bills unpaid")[0]?.name).toBe("bills.markUnpaid");
    expect(catalog.search("delete unpaid bills")[0]?.name).toBe("bills.deleteUnpaid");
  });

  test("keeps payment-state instructions and literal names ahead of inferred data filters", () => {
    const catalog = ToolCatalog.create({
      "collections.readLateBills": {
        description: "Read overdue unpaid bills",
        execute: () => ToolResult.success(),
      },
      "guides.readOverdueInstructions": {
        description: "Read instructions about overdue invoice filtering",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read overdue invoice instructions")[0]?.name).toBe(
      "guides.readOverdueInstructions",
    );
    expect(catalog.search("collections.readLateBills")[0]?.name).toBe("collections.readLateBills");
  });

  test("does not prefer a matching-state writer over a bill reader", () => {
    const catalog = ToolCatalog.create({
      "billing.markPaid": {
        description: "Update bill status to paid",
        execute: () => ToolResult.success(),
      },
      "billing.readBill": {
        description: "Read bill payment status",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show paid bills")[0]?.name).toBe("billing.readBill");
  });

  test("uses a primary payment declaration instead of a misleading unpaid name", () => {
    const catalog = ToolCatalog.create({
      "billing.listUnpaid": {
        description: "List paid bills, not unpaid balances",
        execute: () => ToolResult.success(),
      },
      "ledger.open": { description: "Read unpaid bills", execute: () => ToolResult.success() },
    });

    expect(catalog.search("show bills that have not been paid")[0]?.name).toBe("ledger.open");
  });

  test("does not declare a promised future payment to be completed", () => {
    const catalog = ToolCatalog.create({
      "billing.readPaidFutureBills": {
        description: "Read invoices that will be paid later",
        execute: () => ToolResult.success(),
      },
      "ledger.lookup": {
        description: "Read paid bill receipts",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show paid bill receipts")[0]?.name).toBe("ledger.lookup");
  });

  test.each([
    "turn these duplicate contacts into a single contact",
    "make two duplicate person records into one contact",
    "make these duplicate address book entries into one record",
    "merge duplicate contact records",
  ])(
    "consolidates existing contact records rather than detecting or deleting them for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "directory.findDuplicateContacts": {
          description: "Find duplicate contact records without modifying them",
          execute: () => ToolResult.success(),
        },
        "contacts.deleteDuplicateContacts": {
          description: "Delete duplicate contact records and discard their details",
          execute: () => ToolResult.success(),
        },
        "contacts.createContact": {
          description: "Create one new contact from a template",
          execute: () => ToolResult.success(),
        },
        "ledger.mergeRecords": {
          description: "Merge duplicate billing records into one record",
          execute: () => ToolResult.success(),
        },
        "addressBook.reconcile": {
          description:
            "Consolidate duplicate contact records into one contact while retaining details",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("addressBook.reconcile");
    },
  );

  test("reads duplicate candidates rather than executing their potential consolidation", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts into one contact",
        execute: () => ToolResult.success(),
      },
      "directory.findDuplicateContacts": {
        description: "Find duplicate contact records",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("find duplicate contacts that could be consolidated into one contact")[0]
        ?.name,
    ).toBe("directory.findDuplicateContacts");
    expect(
      catalog.search("find duplicate contacts but do not consolidate them into one contact")[0]
        ?.name,
    ).toBe("directory.findDuplicateContacts");
  });

  test("does not reinterpret explicit duplicate-contact deletion as a merge", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.deleteDuplicateContacts": {
        description: "Delete duplicate contact records",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("delete duplicate contacts but leave one contact")[0]?.name).toBe(
      "contacts.deleteDuplicateContacts",
    );
  });

  test("does not interpret making a new contact from a template as consolidating existing records", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.createContact": {
        description: "Create one new contact from a template",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("make one new contact from a template")[0]?.name).toBe(
      "contacts.createContact",
    );
  });

  test("does not mistake a contact copy request for changing the existing contacts", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.copyDuplicateContacts": {
        description: "Copy duplicate contact records into a new contact copy",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("make copies of duplicate contacts into one contact copy")[0]?.name).toBe(
      "contacts.copyDuplicateContacts",
    );
  });

  test("does not turn a report about contact duplicates into a record merge", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.makeDuplicateReport": {
        description: "Create one report record about duplicate contacts",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("make a report of duplicate contacts into one record")[0]?.name).toBe(
      "contacts.makeDuplicateReport",
    );
  });

  test("preserves field-level contact updates instead of selecting a whole-record merge", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.combineFields": {
        description: "Update duplicate contact fields",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("merge duplicate contact fields")[0]?.name).toBe(
      "contacts.combineFields",
    );
  });

  test("does not derive consolidation from an explicitly negated make command", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "directory.findDuplicateContacts": {
        description: "Find duplicate contact records",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("do not make duplicate contacts into one entry; find duplicates")[0]?.name,
    ).toBe("directory.findDuplicateContacts");
  });

  test("preserves consolidation instructions and exact names as such", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "contacts.readGuide": {
        description: "Read instructions for consolidating duplicate contacts into one contact",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("read instructions for consolidating duplicate contacts into one contact")[0]
        ?.name,
    ).toBe("contacts.readGuide");
    expect(catalog.search("contacts.merge")[0]?.name).toBe("contacts.merge");
  });

  test("recognizes a primary turn-into-one declaration for an address-book merger", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts into one contact",
        execute: () => ToolResult.success(),
      },
      "addressBook.reconcile": {
        description: "Turn duplicate address book entries into one contact",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("turn duplicate address book entries into one entry")[0]?.name).toBe(
      "addressBook.reconcile",
    );
  });

  test("does not globally equate people with contacts or route noncontact merges to the address book", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts",
        execute: () => ToolResult.success(),
      },
      "identity.readPeople": {
        description: "Read people records",
        execute: () => ToolResult.success(),
      },
      "inventory.mergeRows": {
        description: "Merge duplicate inventory rows",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("people").map((tool) => tool.name)).toEqual(["identity.readPeople"]);
    expect(catalog.search("merge duplicate inventory rows")[0]?.name).toBe("inventory.mergeRows");
  });

  test("requires contact evidence for new consolidation aliases without changing other merge requests", () => {
    const catalog = ToolCatalog.create({
      "ledger.mergeRows": { description: "Merge ledger rows", execute: () => ToolResult.success() },
      "contacts.reconcile": {
        description: "Consolidate duplicate contacts into one contact",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog
        .search("turn duplicate address book entries into one contact")
        .map((tool) => tool.name),
    ).toEqual(["contacts.reconcile"]);
    expect(catalog.search("merge ledger rows")[0]?.name).toBe("ledger.mergeRows");
  });

  test("does not substitute a human-associated billing merge for contact consolidation", () => {
    const catalog = ToolCatalog.create({
      "ledger.mergePeopleRecords": {
        description: "Merge duplicate person billing records",
        execute: () => ToolResult.success(),
      },
      "addressBook.reconcile": {
        description: "Consolidate duplicate address book entries into one entry",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("make two duplicate people records into one contact")[0]?.name).toBe(
      "addressBook.reconcile",
    );
  });

  test("keeps a broad person-record detector ahead of a writer for a read request", () => {
    const catalog = ToolCatalog.create({
      "contacts.merge": {
        description: "Merge duplicate contacts into one contact",
        execute: () => ToolResult.success(),
      },
      "people.readCandidates": {
        description: "Find duplicate person records",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("find duplicate person records that could be consolidated into one contact")[0]
        ?.name,
    ).toBe("people.readCandidates");
  });

  test("does not make incidental contact details the object of an invoice-duplicate lookup", () => {
    const catalog = ToolCatalog.create({
      "contacts.findDuplicates": {
        description: "Find duplicate contact records",
        execute: () => ToolResult.success(),
      },
      "invoices.findUnpaidDuplicates": {
        description: "Find duplicate unpaid invoice records",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("find duplicate unpaid invoices with supplier contact details")[0]?.name,
    ).toBe("invoices.findUnpaidDuplicates");
  });

  test.each([
    "dataset row webhook",
    "project item webhook",
    "configure webhook for project item changes",
  ])("prefers a subscription over activity readers for %s", (query) => {
    const catalog = ToolCatalog.create({
      "projects.datasetRowItemActivity": {
        description:
          "Inspect dataset row and project item activity, including webhook delivery history and registration changes",
        execute: () => ToolResult.success(),
      },
      "hooks.deliveries": {
        description: "Read webhook delivery history",
        execute: () => ToolResult.success(),
      },
      "hooks.subscribe": {
        description: "Register a webhook for dataset row and project item changes",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)[0]?.name).toBe("hooks.subscribe");
  });

  test.each([
    "read webhook registration history",
    "webhook registration audit history",
    "read webhook history including registrations and configuration changes",
  ])("preserves an explicit history request: %s", (query) => {
    const catalog = ToolCatalog.create({
      "hooks.registerWebhookConfiguration": {
        description: "Register a webhook for project item changes",
        execute: () => ToolResult.success(),
      },
      "hooks.inspect": {
        description: "Read webhook registration history",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)[0]?.name).toBe("hooks.inspect");
  });

  test.each([
    "read current webhook subscription settings",
    "inspect webhook configuration including registered project items",
    "show webhook subscription configuration",
  ])("reads current subscription configuration rather than changing it: %s", (query) => {
    const catalog = ToolCatalog.create({
      "hooks.registerWebhookSubscriptionSettings": {
        description: "Register a webhook subscription for project item changes",
        execute: () => ToolResult.success(),
      },
      "hooks.inspect": {
        description: "Read current webhook subscription configuration",
        execute: () => ToolResult.success(),
      },
      "hooks.audit": {
        description: "Read webhook subscription configuration change history",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)[0]?.name).toBe("hooks.inspect");
  });

  test("does not borrow subscription purpose from incidental instructions or a denied ability", () => {
    const catalog = ToolCatalog.create({
      "projects.configureWebhookActivity": {
        description: "Read project item activity; cannot register a webhook",
        execute: () => ToolResult.success(),
      },
      "hooks.subscribe": {
        description: "Register a webhook for project item changes",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("project item webhook")[0]?.name).toBe("hooks.subscribe");
    expect(catalog.search("projects.configureWebhookActivity")[0]?.name).toBe(
      "projects.configureWebhookActivity",
    );
  });

  test("keeps primary subscription setup distinct from its audit-log event topic", () => {
    const catalog = ToolCatalog.create({
      "hooks.auditLog": {
        description: "Read webhook audit log history",
        execute: () => ToolResult.success(),
      },
      "hooks.subscribe": {
        description: "Register a webhook for audit log changes",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("register webhook for audit log changes")[0]?.name).toBe(
      "hooks.subscribe",
    );
  });

  test("keeps delivery retries and deletion distinct from subscription setup", () => {
    const catalog = ToolCatalog.create({
      "hooks.subscribe": {
        description: "Register a webhook for project item changes",
        execute: () => ToolResult.success(),
      },
      "hooks.deleteSubscription": {
        description: "Delete a webhook subscription",
        execute: () => ToolResult.success(),
      },
      "hooks.retryDelivery": {
        description: "Retry a failed webhook delivery",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("retry failed webhook delivery")[0]?.name).toBe("hooks.retryDelivery");
    expect(catalog.search("delete webhook subscription")[0]?.name).toBe("hooks.deleteSubscription");
  });

  test("preserves webhook instructions rather than ranking setup ahead of them", () => {
    const catalog = ToolCatalog.create({
      "hooks.subscribe": {
        description: "Register a webhook for project item changes",
        execute: () => ToolResult.success(),
      },
      "hooks.readGuide": {
        description: "Read instructions for configuring project item webhooks",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read instructions for configuring project item webhooks")[0]?.name).toBe(
      "hooks.readGuide",
    );
  });

  test("requires remote callback evidence rather than interpreting programming callbacks as subscriptions", () => {
    const catalog = ToolCatalog.create({
      "hooks.subscribe": {
        description: "Register an HTTP callback URL for dataset row changes",
        execute: () => ToolResult.success(),
      },
      "hooks.readActivity": {
        description: "Read dataset row activity including callback endpoint configuration history",
        execute: () => ToolResult.success(),
      },
      "code.addCallback": {
        description: "Add a programming callback function for dataset row processing",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("configure HTTP callback URL for dataset row changes")[0]?.name).toBe(
      "hooks.subscribe",
    );
    expect(
      catalog.search("add programming callback function for dataset row processing")[0]?.name,
    ).toBe("code.addCallback");
  });

  test("does not interpret a bare webhook mention as a creation request", () => {
    const catalog = ToolCatalog.create({
      "hooks.audit": { description: "Read webhook history", execute: () => ToolResult.success() },
      "hooks.subscribe": {
        description: "Register a webhook subscription",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("webhook").map((tool) => tool.name)).toEqual([
      "hooks.audit",
      "hooks.subscribe",
    ]);
  });

  test("keeps a related audit alternative ahead of unrelated names without claiming it configures a subscription", () => {
    const catalog = ToolCatalog.create({
      "projects.itemInventory": {
        description: "Read a project item inventory",
        execute: () => ToolResult.success(),
      },
      "hooks.subscribe": {
        description: "Register a webhook for project item changes",
        execute: () => ToolResult.success(),
      },
      "projects.readActivity": {
        description: "Read project item activity including webhook subscription history",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog
        .search("project item webhook")
        .map((tool) => tool.name)
        .slice(0, 2),
    ).toEqual(["hooks.subscribe", "projects.readActivity"]);
  });

  test.each([
    "read project audit history including webhook registrations and create events",
    "read webhook registration history; do not configure subscriptions",
  ])("keeps the primary history read despite incidental setup words: %s", (query) => {
    const catalog = ToolCatalog.create({
      "hooks.registerWebhookSubscription": {
        description: "Register a webhook subscription for project changes",
        execute: () => ToolResult.success(),
      },
      "projects.readActivity": {
        description: "Read project audit history including webhook registration changes",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(query)[0]?.name).toBe("projects.readActivity");
  });

  test.each(["reshedule appoitment", "reschedul appointmnt"])(
    "recovers an appointment time updater as a typo-only rescheduling alternative: %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "appointments.reschedule": {
          description: "Reschedule an appointment to a new date",
          execute: () => ToolResult.success(),
        },
        "appointments.edit": {
          description: "Update appointment properties including start and end times",
          execute: () => ToolResult.success(),
        },
        "appointments.cancel": {
          description: "Cancel an appointment",
          execute: () => ToolResult.success(),
        },
        "appointments.rename": {
          description: "Update appointment title and description",
          execute: () => ToolResult.success(),
        },
        "deployments.update": {
          description: "Update deployment start and end times",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query).map((tool) => tool.name)).toEqual([
        "appointments.reschedule",
        "appointments.edit",
      ]);
    },
  );

  test("recovers a directly described time edit even when the operation was already interpreted as rescheduling", () => {
    const catalog = ToolCatalog.create({
      "appointments.reschedule": {
        description: "Reschedule an appointment",
        execute: () => ToolResult.success(),
      },
      "appointments.edit": {
        description: "Update appointment start and end times",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reshedule appoitment").map((tool) => tool.name)).toEqual([
      "appointments.reschedule",
      "appointments.edit",
    ]);
  });

  test("recovers a generic calendar-event updater when a typo requests a different event date", () => {
    const catalog = ToolCatalog.create({
      "events.reschedule": {
        description: "Reschedule a calendar event",
        execute: () => ToolResult.success(),
      },
      "events.patch": {
        description: "Modify calendar event fields, including the scheduled date",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reshedule calndar evnt").map((tool) => tool.name)).toEqual([
      "events.reschedule",
      "events.patch",
    ]);
  });

  test.each([
    "Update appointment title. Start and end times are read only.",
    "Update appointment title, not the start or end times.",
    "Update appointment properties except start and end times.",
    "Update appointment properties excluding date fields.",
    "Update appointment labels and read the current start time.",
    "Update appointment fields including start times, which are read-only.",
    "Update appointment labels then inspect the start and end times.",
    "Read appointment times without modifying the appointment.",
    "Update a deployment schedule using appointment start times as input.",
    "Update a user's timezone for appointment start times.",
  ])(
    "does not recover an updater from incidental, denied, or read-only timing evidence: %s",
    (description) => {
      const catalog = ToolCatalog.create({
        "appointments.reschedule": {
          description: "Reschedule an appointment to a new date",
          execute: () => ToolResult.success(),
        },
        "appointments.patch": { description, execute: () => ToolResult.success() },
      });

      expect(catalog.search("reshedule appoitment").map((tool) => tool.name)).toEqual([
        "appointments.reschedule",
      ]);
    },
  );

  test("does not make an appointment updater eligible for rescheduling a noncalendar object", () => {
    const catalog = ToolCatalog.create({
      "shipments.reschedule": {
        description: "Reschedule a shipment",
        execute: () => ToolResult.success(),
      },
      "appointments.patch": {
        description: "Update calendar appointment start and end times",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reshedule shipmnt").map((tool) => tool.name)).toEqual([
      "shipments.reschedule",
    ]);
  });

  test("retains literal timing-independent updaters and exact names without inventing a typo-only alternative", () => {
    const catalog = ToolCatalog.create({
      "appointments.reschedule": {
        description: "Reschedule an appointment",
        execute: () => ToolResult.success(),
      },
      "appointments.rename": {
        description: "Update appointment title",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reschedule appointment").map((tool) => tool.name)).toContain(
      "appointments.rename",
    );
    expect(catalog.search("appointments.rename")[0]?.name).toBe("appointments.rename");
    expect(catalog.search("reshedule appoitment").map((tool) => tool.name)).not.toContain(
      "appointments.rename",
    );
  });

  test("does not recover the time-update alternative when update is explicitly excluded", () => {
    const catalog = ToolCatalog.create({
      "appointments.reschedule": {
        description: "Reschedule an appointment",
        execute: () => ToolResult.success(),
      },
      "appointments.patch": {
        description: "Update appointment properties including start and end times",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search("reshedule appoitment without modifying").map((tool) => tool.name),
    ).toEqual(["appointments.reschedule"]);
  });

  test("does not use a time-related name as evidence that appointment times can be edited", () => {
    const catalog = ToolCatalog.create({
      "appointments.reschedule": {
        description: "Reschedule an appointment",
        execute: () => ToolResult.success(),
      },
      "appointments.updateStartEndTimes": {
        description: "Update appointment labels",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("reshedule appoitment").map((tool) => tool.name)).toEqual([
      "appointments.reschedule",
    ]);
  });

  test.each(["overde unpaidd biils", "overdu unpaidd invocies"])(
    "recovers an advertised status-and-deadline invoice reader for typo-only filters: %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "statements.listLate": {
          description: "List overdue unpaid bills and invoices",
          execute: () => ToolResult.success(),
        },
        "statements.query": {
          description: "Query current bills using payment status and due date filters",
          execute: () => ToolResult.success(),
        },
        "statements.listPaid": {
          description: "Read paid bills and invoices",
          execute: () => ToolResult.success(),
        },
        "tasks.query": {
          description: "Query current tasks using payment status and due date filters",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query).map((tool) => tool.name)).toEqual([
        "statements.listLate",
        "statements.query",
      ]);
    },
  );

  test.each([
    { query: "unpaidd biils", name: "billing.readUnpaid" },
    { query: "paidd biils", name: "billing.readPaid" },
    { query: "settld biils", name: "billing.readPaid" },
    { query: "not yet paidd biils", name: "billing.readUnpaid" },
  ])(
    "preserves paid versus unpaid direction while recovering a generic reader: $query",
    ({ query, name }) => {
      const catalog = ToolCatalog.create({
        "billing.readPaid": {
          description: "Read paid and settled bills",
          execute: () => ToolResult.success(),
        },
        "billing.readUnpaid": {
          description: "Read unpaid bills",
          execute: () => ToolResult.success(),
        },
        "billing.query": {
          description: "Query bills using payment status filters",
          execute: () => ToolResult.success(),
        },
      });

      const names = catalog.search(query).map((tool) => tool.name);

      expect(names[0]).toBe(name);
      expect(names).toContain("billing.query");
      expect(names).not.toContain(
        name === "billing.readPaid" ? "billing.readUnpaid" : "billing.readPaid",
      );
    },
  );

  test.each([
    "Query bills using payment status filters",
    "Query bills using due date filters",
    "Read bills with payment status and due date fields",
    "Read bills. A separate tool uses payment status and due date filters.",
    "Read bills without payment status and due date filters",
    "Query bills using payment status filters but not due date filters",
    "Read instructions about bill payment status and due date filters",
    "Read bill history including saved payment status and due date filters",
    "Read bills using payment status and due date filter examples",
    "Read bills using names of payment status and due date filters",
    "Update bills using payment status and due date filters",
    "Query tasks using payment status and due date filters with invoice references",
  ])(
    "does not recover a reader with missing, incidental, denied, or nonread filter evidence: %s",
    (description) => {
      const catalog = ToolCatalog.create({
        "bills.listOverdue": {
          description: "Read overdue unpaid bills",
          execute: () => ToolResult.success(),
        },
        "bills.query": { description, execute: () => ToolResult.success() },
      });

      expect(catalog.search("overde unpaidd biils").map((tool) => tool.name)).toEqual([
        "bills.listOverdue",
      ]);
    },
  );

  test("does not use a filter-related name to claim a generic reader supports invoice filters", () => {
    const catalog = ToolCatalog.create({
      "bills.listOverdue": {
        description: "Read overdue unpaid bills",
        execute: () => ToolResult.success(),
      },
      "bills.queryPaymentStatusDueDateFilters": {
        description: "Read bill identifiers",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("overde unpaidd biils").map((tool) => tool.name)).toEqual([
      "bills.listOverdue",
    ]);
  });

  test("does not recover a paid-only filter reader for an unpaid request", () => {
    const catalog = ToolCatalog.create({
      "bills.listOverdue": {
        description: "Read overdue unpaid bills",
        execute: () => ToolResult.success(),
      },
      "bills.query": {
        description: "Query paid bills using payment status and due date filters",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("overde unpaidd biils").map((tool) => tool.name)).toEqual([
      "bills.listOverdue",
    ]);
  });

  test("does not claim generic invoice filters support mutations or a different subject", () => {
    const catalog = ToolCatalog.create({
      "bills.query": {
        description: "Query bills using payment status and due date filters",
        execute: () => ToolResult.success(),
      },
      "tasks.findOverdue": {
        description: "Find overdue unpaid tasks",
        execute: () => ToolResult.success(),
      },
      "bills.deleteUnpaid": {
        description: "Delete unpaid bills",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("find overde unpaidd tasls").map((tool) => tool.name)).toEqual([
      "tasks.findOverdue",
    ]);
    expect(catalog.search("delet unpaidd biils").map((tool) => tool.name)).toEqual([
      "bills.deleteUnpaid",
    ]);
  });

  test("preserves original literal matches and exact names without broadening typo-only eligibility", () => {
    const catalog = ToolCatalog.create({
      "bills.listOverdue": {
        description: "Read overdue unpaid bills",
        execute: () => ToolResult.success(),
      },
      "bills.readIdentifiers": {
        description: "Read bill identifiers",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("overdue unpaid bills").map((tool) => tool.name)).toContain(
      "bills.readIdentifiers",
    );
    expect(catalog.search("bills.readIdentifiers")[0]?.name).toBe("bills.readIdentifiers");
    expect(catalog.search("overde unpaidd biils").map((tool) => tool.name)).not.toContain(
      "bills.readIdentifiers",
    );
  });

  test("does not infer a filter scope from an ambiguous bill-object correction", () => {
    const catalog = ToolCatalog.create({
      "billing.readPaid": { description: "Read paid bills", execute: () => ToolResult.success() },
      "billing.readUnpaid": {
        description: "Read unpaid bills",
        execute: () => ToolResult.success(),
      },
      "billing.query": {
        description: "Query bills using payment status filters",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("not yet paidd bilsl").map((tool) => tool.name)).not.toContain(
      "billing.query",
    );
  });

  test("recovers due-date filtering without interpreting not-overdue as paid or unpaid", () => {
    const catalog = ToolCatalog.create({
      "bills.readUpcoming": {
        description: "Read bills not overdue",
        execute: () => ToolResult.success(),
      },
      "bills.query": {
        description: "Query current bills using due date filters",
        execute: () => ToolResult.success(),
      },
      "bills.queryCompletion": {
        description: "Query bills using payment status filters",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("biils not overdu").map((tool) => tool.name)).toEqual([
      "bills.readUpcoming",
      "bills.query",
    ]);
  });

  test("keeps a not-overdue reader ahead of an already eligible past-deadline match", () => {
    const catalog = ToolCatalog.create({
      "bills.readUpcoming": {
        description: "Read bills not overdue",
        execute: () => ToolResult.success(),
      },
      "bills.queryPast": {
        description: "Query overdue bills using due date filters",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("biils not overdu").map((tool) => tool.name)).toEqual([
      "bills.readUpcoming",
      "bills.queryPast",
    ]);
  });

  test.each(["supplier invoices", "list supplier invoices", "supplier-invoices"])(
    "ranks invoice-record readers ahead of related supplier profiles and payments: %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "suppliers.listSupplierProfiles": {
          description: "List supplier profiles with invoice identifiers",
          execute: () => ToolResult.success(),
        },
        "suppliers.listSupplierPayments": {
          description: "List supplier payments and their associated invoices",
          execute: () => ToolResult.success(),
        },
        "invoices.listSupplierInvoices": {
          description: "List supplier invoices with amounts and due dates",
          execute: () => ToolResult.success(),
        },
        "receivables.scan": {
          description: "Find outstanding invoices",
          execute: () => ToolResult.success(),
        },
        "receivables.readOne": {
          description: "Read a single invoice by identifier",
          execute: () => ToolResult.success(),
        },
      });

      expect(
        catalog
          .search(query)
          .map((tool) => tool.name)
          .slice(0, 3),
      ).toEqual(["invoices.listSupplierInvoices", "receivables.scan", "receivables.readOne"]);
    },
  );

  test.each(["list-bills", "list bill records"])(
    "prefers collection readers to single-record readers for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "bills.getBill": {
          description: "Read a single bill by identifier",
          execute: () => ToolResult.success(),
        },
        "bills.listBills": {
          description: "List bill records",
          execute: () => ToolResult.success(),
        },
        "collections.scan": {
          description: "Find outstanding bills",
          execute: () => ToolResult.success(),
        },
      });

      expect(
        catalog
          .search(query)
          .map((tool) => tool.name)
          .slice(0, 2),
      ).toEqual(["bills.listBills", "collections.scan"]);
    },
  );

  test("does not derive invoice output from a name or incidental invoice references", () => {
    const catalog = ToolCatalog.create({
      "suppliers.listSupplierInvoices": {
        description: "Read supplier profiles. Invoice records are linked by identifier.",
        execute: () => ToolResult.success(),
      },
      "collections.readRecords": {
        description: "Read supplier invoice records",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("supplier invoices")[0]?.name).toBe("collections.readRecords");
    expect(catalog.search("suppliers.listSupplierInvoices")[0]?.name).toBe(
      "suppliers.listSupplierInvoices",
    );
  });

  test.each([
    "List supplier profiles including invoice references",
    "List supplier payments associated with invoices",
    "Read invoice history",
    "Read invoice totals",
    "Read invoice templates",
    "List invoice payment records",
    "List invoice status fields",
    "Create supplier invoices",
  ])("does not treat related or nonreading output as an invoice collection: %s", (description) => {
    const catalog = ToolCatalog.create({
      "suppliers.listSupplierInvoices": { description, execute: () => ToolResult.success() },
      "collections.scan": {
        description: "Read invoice records",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("supplier invoices")[0]?.name).toBe("collections.scan");
  });

  test.each([
    {
      query: "read supplier invoice totals",
      name: "suppliers.readInvoiceTotals",
      description: "Read supplier invoice totals",
    },
    {
      query: "read history of supplier invoices",
      name: "suppliers.readInvoiceHistory",
      description: "Read supplier invoice history",
    },
    {
      query: "list supplier profiles with invoice links",
      name: "suppliers.listSupplierProfiles",
      description: "List supplier profiles with invoice links",
    },
    {
      query: "read supplier payments associated with invoices",
      name: "suppliers.listSupplierPayments",
      description: "Read supplier payments associated with invoices",
    },
  ])("preserves a primary non-invoice-object request: $query", ({ query, name, description }) => {
    const catalog = ToolCatalog.create({
      "collections.scan": {
        description: "Read supplier invoice records",
        execute: () => ToolResult.success(),
      },
      [name]: { description, execute: () => ToolResult.success() },
    });

    expect(catalog.search(query)[0]?.name).toBe(name);
  });

  test("keeps paid/unpaid scope and mutation intent ahead of invoice collection preference", () => {
    const catalog = ToolCatalog.create({
      "suppliers.listSupplierInvoices": {
        description: "List paid supplier invoices",
        execute: () => ToolResult.success(),
      },
      "collections.readOne": {
        description: "Read one unpaid supplier invoice",
        execute: () => ToolResult.success(),
      },
      "suppliers.deleteInvoices": {
        description: "Delete supplier invoices",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("show unpaid supplier invoices")[0]?.name).toBe("collections.readOne");
    expect(catalog.search("delete supplier invoices")[0]?.name).toBe("suppliers.deleteInvoices");
  });

  test("retains a single-record request and explicit invoice documentation", () => {
    const catalog = ToolCatalog.create({
      "invoices.list": {
        description: "List supplier invoices",
        execute: () => ToolResult.success(),
      },
      "suppliers.readSupplierInvoice": {
        description: "Read one supplier invoice by identifier",
        execute: () => ToolResult.success(),
      },
      "suppliers.readGuide": {
        description: "Read a guide about supplier invoices",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read one supplier invoice by identifier")[0]?.name).toBe(
      "suppliers.readSupplierInvoice",
    );
    expect(catalog.search("read supplier invoices guide")[0]?.name).toBe("suppliers.readGuide");
  });

  test("does not narrow a mixed invoice-and-payment request to only invoice records", () => {
    const catalog = ToolCatalog.create({
      "collections.scan": {
        description: "Read supplier invoice records",
        execute: () => ToolResult.success(),
      },
      "suppliers.readInvoicesAndPayments": {
        description: "Read supplier invoices and payments",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read supplier invoices and payments")[0]?.name).toBe(
      "suppliers.readInvoicesAndPayments",
    );
  });

  test.each([
    "arrange appointment participants",
    "create a meeting with guests",
    "schedule meeting invitees",
    "set up an event for attendees",
  ])(
    "ranks attendee availability behind event creation but ahead of generic listings for %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "planner.listAppointmentMeetingGuests": {
          description: "List calendar appointments, events, and attendee details",
          execute: () => ToolResult.success(),
        },
        "planner.createSession": {
          description: "Schedule a calendar appointment with participants and a start time",
          execute: () => ToolResult.success(),
        },
        "planner.findWindow": {
          description: "Find available appointment times for meeting participants and guests",
          execute: () => ToolResult.success(),
        },
      });

      expect(
        catalog
          .search(query)
          .map((tool) => tool.name)
          .slice(0, 3),
      ).toEqual([
        "planner.createSession",
        "planner.findWindow",
        "planner.listAppointmentMeetingGuests",
      ]);
    },
  );

  test.each([
    "Find available appointment times for meeting participants",
    "Read attendee availability across calendars",
    "Compute free meeting slots for invitees",
  ])(
    "uses a primary availability declaration rather than endpoint-name overlap: %s",
    (description) => {
      const catalog = ToolCatalog.create({
        "planner.listAppointmentParticipants": {
          description: "List appointment participants and event identifiers",
          execute: () => ToolResult.success(),
        },
        "planner.create": {
          description: "Create a calendar appointment",
          execute: () => ToolResult.success(),
        },
        "planner.findWindow": { description, execute: () => ToolResult.success() },
      });

      expect(
        catalog
          .search("create an appointment with participants")
          .map((tool) => tool.name)
          .slice(0, 2),
      ).toEqual(["planner.create", "planner.findWindow"]);
    },
  );

  test.each([
    "Read appointment availability history for participants",
    "Read participant profiles with appointment availability links",
    "List appointments including attendee availability",
    "Read attendee calendar identifiers; cannot calculate availability",
    "Read calendar availability instructions for participants",
    "Read server availability for attendee calendar synchronization",
  ])(
    "does not derive availability output from historical, incidental, or denied mentions: %s",
    (description) => {
      const catalog = ToolCatalog.create({
        "planner.listAppointmentParticipants": {
          description: "List appointment participants and event identifiers",
          execute: () => ToolResult.success(),
        },
        "planner.create": {
          description: "Create a calendar appointment with participants",
          execute: () => ToolResult.success(),
        },
        "planner.findWindow": { description, execute: () => ToolResult.success() },
      });

      expect(
        catalog
          .search("create an appointment with participants")
          .map((tool) => tool.name)
          .slice(0, 2),
      ).toEqual(["planner.create", "planner.listAppointmentParticipants"]);
    },
  );

  test.each(["list appointment events with attendees", "read appointment attendee history"])(
    "retains a primary event-list/history request: %s",
    (query) => {
      const catalog = ToolCatalog.create({
        "planner.listAppointmentEventAttendees": {
          description: "Read appointment event attendee history",
          execute: () => ToolResult.success(),
        },
        "planner.create": {
          description: "Create a calendar appointment with participants",
          execute: () => ToolResult.success(),
        },
        "planner.findWindow": {
          description: "Find available appointment times for attendees",
          execute: () => ToolResult.success(),
        },
      });

      expect(catalog.search(query)[0]?.name).toBe("planner.listAppointmentEventAttendees");
    },
  );

  test("retains a primary availability read without turning it into event creation", () => {
    const catalog = ToolCatalog.create({
      "planner.createAppointment": {
        description: "Create a calendar appointment",
        execute: () => ToolResult.success(),
      },
      "planner.listAppointments": {
        description: "List calendar appointments",
        execute: () => ToolResult.success(),
      },
      "planner.readParticipantAvailability": {
        description: "Read participant availability across appointment calendars",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("find appointment participant availability")[0]?.name).toBe(
      "planner.readParticipantAvailability",
    );
  });

  test("does not infer event creation from a task whose recipients are meeting attendees", () => {
    const catalog = ToolCatalog.create({
      "planner.createAppointment": {
        description: "Create a calendar appointment with attendees",
        execute: () => ToolResult.success(),
      },
      "planner.findWindow": {
        description: "Find attendee availability for appointments",
        execute: () => ToolResult.success(),
      },
      "jobs.createTask": {
        description: "Create a server task for meeting attendees",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("create a server task for meeting attendees")[0]?.name).toBe(
      "jobs.createTask",
    );
  });

  test("preserves scheduling instructions and exact names", () => {
    const catalog = ToolCatalog.create({
      "planner.create": {
        description: "Create a calendar event with attendees",
        execute: () => ToolResult.success(),
      },
      "planner.findWindow": {
        description: "Find attendee availability for calendar events",
        execute: () => ToolResult.success(),
      },
      "planner.readGuide": {
        description: "Read instructions for scheduling events with attendees",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("read instructions for scheduling events with attendees")[0]?.name).toBe(
      "planner.readGuide",
    );
    expect(catalog.search("planner.findWindow")[0]?.name).toBe("planner.findWindow");
  });

  test("does not create attendee-scheduling intent from a negated command", () => {
    const catalog = ToolCatalog.create({
      "planner.listAppointmentEventAttendees": {
        description: "Read appointment event attendee history",
        execute: () => ToolResult.success(),
      },
      "planner.create": {
        description: "Create a calendar appointment with guests",
        execute: () => ToolResult.success(),
      },
      "planner.findWindow": {
        description: "Find available appointment times for guests",
        execute: () => ToolResult.success(),
      },
    });

    expect(
      catalog.search(
        "do not schedule an appointment for guests; read appointment event attendees",
      )[0]?.name,
    ).toBe("planner.listAppointmentEventAttendees");
  });

  test("does not treat a bare attendee mention as a scheduling command", () => {
    const catalog = ToolCatalog.create({
      "planner.listAppointmentAttendees": {
        description: "List appointment attendees",
        execute: () => ToolResult.success(),
      },
      "planner.findWindow": {
        description: "Find appointment attendee availability",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("appointment attendees")[0]?.name).toBe(
      "planner.listAppointmentAttendees",
    );
  });

  test("query casing does not change identifier tokenization or ranking", () => {
    const catalog = ToolCatalog.create({
      "crm.customerInvoicesArchive": {
        description: "Historical records " + "with details ".repeat(20),
        execute: () => ToolResult.success(),
      },
      "crm.customerInvoices": { description: "Read records", execute: () => ToolResult.success() },
    });

    expect(catalog.search("CustomerInvoices")).toEqual(catalog.search("CUSTOMERINVOICES"));
    expect(catalog.search("CustomerInvoices")).toEqual(catalog.search("customerinvoices"));
  });

  test.each([
    { query: "invoices", description: "Read an invoice" },
    { query: "deliveries", description: "Inspect delivery history" },
    { query: "policies", description: "Review a policy" },
    { query: "repositories", description: "Inspect a repository" },
    { query: "messages", description: "Read a message" },
    { query: "boxes", description: "Open a box" },
  ])("matches regular plural intent $query to a singular description", ({ query, description }) => {
    const catalog = ToolCatalog.create({
      inspect: { description, execute: () => ToolResult.success() },
    });

    expect(catalog.search(query).map((tool) => tool.name)).toEqual(["inspect"]);
  });

  test.each([
    { query: "news", description: "Announce a new release" },
    { query: "status", description: "Read statu data" },
    { query: "analysis", description: "Read analysi data" },
    { query: "access", description: "Read acces data" },
    { query: "series", description: "Read sery data" },
    { query: "species", description: "Read specy data" },
    { query: "physics", description: "Read physic data" },
    { query: "s3keys", description: "Read s3key data" },
  ])("does not manufacture a singular match for $query", ({ query, description }) => {
    const catalog = ToolCatalog.create({
      inspect: { description, execute: () => ToolResult.success() },
    });

    expect(catalog.search(query)).toEqual([]);
  });

  test("deduplicates plural aliases and explicit singular query tokens", () => {
    const catalog = ToolCatalog.create({
      read: { description: "Read an invoice", execute: () => ToolResult.success() },
      overdue: { description: "Find overdue invoices", execute: () => ToolResult.success() },
    });

    expect(catalog.search("invoices invoice INVOICES")).toEqual(catalog.search("invoices"));
  });

  test("retains exact plural evidence rather than replacing it with a singular token", () => {
    const catalog = ToolCatalog.create({
      single: { description: "Inspect invoice", execute: () => ToolResult.success() },
      multiple: { description: "Inspect invoices", execute: () => ToolResult.success() },
    });

    expect(catalog.search("invoices").map((tool) => tool.name)).toEqual(["multiple", "single"]);
  });

  test("ranks an exact qualified tool name above a longer name containing it", () => {
    const catalog = ToolCatalog.create({
      "crm.listInvoicesArchived": { description: "Read", execute: () => ToolResult.success() },
      "crm.listInvoices": {
        description: "Read customer invoices " + "with pagination ".repeat(10),
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(" CRM.listInvoices ")[0]?.name).toBe("crm.listInvoices");
  });

  test.each([
    { query: "list-invoices", name: "crm.listInvoices", description: "Read billing data" },
    { query: "http-response", name: "readHTTPResponse", description: "Inspect network data" },
    { query: "search_pages", name: "notion.search-pages", description: "Find content" },
    { query: "café", name: "places.lookup", description: "Find a cafe\u0301 nearby" },
    { query: "mail", name: "sendEmail", description: "Send a message" },
    { query: "chron", name: "inspect", description: "Check synchronization state" },
    { query: ".", name: "crm.read", description: "Read data" },
    { query: "資料", name: "資料検索", description: "ドキュメントを探す" },
    { query: "🔥", name: "🔥", description: "" },
    { query: "\u0301", name: "accent", description: "cafe\u0301" },
  ])(
    "finds $name for $query without relying on whitespace-only tokenization",
    ({ query, name, description }) => {
      const catalog = ToolCatalog.create({
        [name]: { description, execute: () => ToolResult.success() },
      });

      expect(catalog.search(query).map((tool) => tool.name)).toEqual([name]);
    },
  );

  test("matches a tool name when its description does not contain the query", () => {
    const catalog = ToolCatalog.create({
      sendEmail: { description: "Send a message", execute: () => ToolResult.success() },
    });

    const matches = catalog.search("sendEmail");

    expect(matches.map((tool) => tool.name)).toEqual(["sendEmail"]);
  });

  test("prioritizes action names over unrelated descriptions mentioning all query terms", () => {
    const catalog = ToolCatalog.create({
      "notion-update": {
        description: "Update Notion pages after search and fetch",
        execute: () => ToolResult.success(),
      },
      "notion-search": { description: "Find pages", execute: () => ToolResult.success() },
      "notion-fetch": { description: "Read a page", execute: () => ToolResult.success() },
      archive: {
        description: "Search and fetch Notion archives",
        execute: () => ToolResult.success(),
      },
    });

    const matches = catalog.search("NOTION search fetch");

    expect(matches.map((tool) => tool.name)).toEqual([
      "notion-search",
      "notion-fetch",
      "notion-update",
      "archive",
    ]);
  });

  test.each([
    ["blank", " "],
    ["unmatched", "unmatched"],
  ])("returns no matches for a %s query", (_name, query) => {
    const catalog = ToolCatalog.create({
      read: { description: "Read a record", execute: () => ToolResult.success() },
    });

    const matches = catalog.search(query);

    expect(matches).toEqual([]);
  });

  test("keeps schema metadata as the caller's read-only reference", () => {
    const inputSchema = Object.freeze({ type: "number" });

    const catalog = ToolCatalog.create({
      read: { description: "Read a number", inputSchema, execute: () => ToolResult.success() },
    });

    const description = catalog.describe("read");

    expect(description?.inputSchema).toBe(inputSchema);
  });

  test("preserves absent and boolean schema metadata", () => {
    const catalog = ToolCatalog.create({
      withoutSchema: { description: "No schema", execute: () => ToolResult.success() },
      unrestricted: {
        description: "Any input",
        inputSchema: true,
        execute: () => ToolResult.success(),
      },
      impossible: {
        description: "No input permitted",
        inputSchema: false,
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.describe("withoutSchema")).toEqual({
      name: "withoutSchema",
      description: "No schema",
    });
    expect(catalog.describe("unrestricted")?.inputSchema).toBe(true);
    expect(catalog.describe("impossible")?.inputSchema).toBe(false);
  });

  test("snapshots callbacks and descriptive fields without invoking them", async () => {
    const definition = {
      description: "Original description",
      execute: () => ToolResult.success(1),
    };

    const catalog = ToolCatalog.create({ read: definition });
    definition.description = "Changed description";
    definition.execute = () => ToolResult.success(2);

    expect(catalog.describe("read")?.description).toBe("Original description");
    expect(catalog.search("original").map((tool) => tool.name)).toEqual(["read"]);
    expect(catalog.search("changed")).toEqual([]);
    expect(await catalog.tools.read?.(undefined, { signal: new AbortController().signal })).toEqual(
      ToolResult.success(1),
    );
  });

  test("keeps independent catalog entries separate", () => {
    const first = ToolCatalog.create({
      first: { description: "Read value", execute: () => ToolResult.success(1) },
    });

    const second = ToolCatalog.create({
      second: { description: "Read value", execute: () => ToolResult.success(2) },
    });

    const firstMatches = first.search("value");
    const secondMatches = second.search("value");

    expect(firstMatches.map((tool) => tool.name)).toEqual(["first"]);
    expect(secondMatches.map((tool) => tool.name)).toEqual(["second"]);
  });

  test("ignores inherited entries in the supplied definitions", () => {
    const definitions = {
      second: { description: "Read value", execute: () => ToolResult.success(2) },
    };

    Object.setPrototypeOf(definitions, {
      inherited: { description: "Read value", execute: () => ToolResult.success(3) },
    });
    const second = ToolCatalog.create(definitions);

    expect(second.search("value").map((tool) => tool.name)).toEqual(["second"]);
    expect(second.describe("inherited")).toBeUndefined();
    expect(second.describe("toString")).toBeUndefined();
    expect(Object.keys(second.tools)).toEqual(["second"]);
  });
});

describe("discovery input validation", () => {
  test.each([
    ["null", null],
    ["numeric query", { query: 42 }],
    ["blank query", { query: " " }],
  ] as const)("rejects %s search arguments", (_name, args) => {
    const discovery = createDiscoveryTools(ToolCatalog.create({}));

    const result = discovery.searchTools(args);

    expect(result).toEqual(
      ToolResult.failure("searchTools expects a non-empty query string in { query }."),
    );
  });

  test.each([
    { name: "zero limit", field: "limit", value: 0 },
    { name: "negative limit", field: "limit", value: -1 },
    { name: "fractional limit", field: "limit", value: 1.5 },
    { name: "null limit", field: "limit", value: null },
    { name: "string limit", field: "limit", value: "5" },
    { name: "infinite limit", field: "limit", value: Infinity },
    { name: "unsafe limit", field: "limit", value: Number.MAX_SAFE_INTEGER + 1 },
    { name: "negative offset", field: "offset", value: -1 },
    { name: "fractional offset", field: "offset", value: 0.5 },
    { name: "null offset", field: "offset", value: null },
    { name: "string offset", field: "offset", value: "0" },
    { name: "NaN offset", field: "offset", value: NaN },
    { name: "unsafe offset", field: "offset", value: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects a $name", ({ field, value }) => {
    const discovery = createDiscoveryTools(ToolCatalog.create({}));

    const result = discovery.searchTools({ query: "records", [field]: value });

    expect(result).toEqual(
      ToolResult.failure(
        field === "limit"
          ? "searchTools limit must be a positive safe integer."
          : "searchTools offset must be a non-negative safe integer.",
      ),
    );
  });

  test.each([
    ["null", null],
    ["numeric name", { name: 42 }],
  ] as const)("rejects %s description arguments", (_name, args) => {
    const discovery = createDiscoveryTools(ToolCatalog.create({}));

    const result = discovery.describeTool(args);

    expect(result).toEqual(
      ToolResult.failure("describeTool expects a tool name string in { name }."),
    );
  });
});

describe("catalog discovery", () => {
  test("pages all matches with five summaries by default and explicit completion", async () => {
    const catalog = ToolCatalog.create(
      Object.fromEntries(
        ["search", "fetch", "list", "count", "export", "status", "delete"].map((name) => [
          `records.${name}`,
          {
            description: `${name} records`,
            inputSchema: { type: "object" },
            execute: () => ToolResult.success(),
          },
        ]),
      ),
    );

    const sandbox = new CodeExecutor({ tools: createDiscoveryTools(catalog) });

    const first = await sandbox.execute('return await tools.searchTools({ query: "records" });');

    const last = await sandbox.execute(
      'return await tools.searchTools({ query: "records", offset: 5 });',
    );

    const beyond = await sandbox.execute(
      'return await tools.searchTools({ query: "records", offset: 99 });',
    );

    const custom = await sandbox.execute(
      'return await tools.searchTools({ query: "records", offset: 1, limit: 2 });',
    );

    const larger = await sandbox.execute(`
      const page = await tools.searchTools({ query: "records", limit: 10 });
      return { count: page.tools.length, total: page.total, nextOffset: page.nextOffset };
    `);

    expect(first.result).toEqual({
      ok: true,
      value: {
        tools: [
          { name: "records.search", description: "search records" },
          { name: "records.fetch", description: "fetch records" },
          { name: "records.list", description: "list records" },
          { name: "records.count", description: "count records" },
          { name: "records.export", description: "export records" },
        ],
        total: 7,
        nextOffset: 5,
      },
    });
    expect(last.result).toEqual({
      ok: true,
      value: {
        tools: [
          { name: "records.status", description: "status records" },
          { name: "records.delete", description: "delete records" },
        ],
        total: 7,
        nextOffset: null,
      },
    });
    expect(beyond.result).toEqual({ ok: true, value: { tools: [], total: 7, nextOffset: null } });
    expect(custom.result).toEqual({
      ok: true,
      value: {
        tools: [
          { name: "records.fetch", description: "fetch records" },
          { name: "records.list", description: "list records" },
        ],
        total: 7,
        nextOffset: 3,
      },
    });
    expect(larger.result).toEqual({ ok: true, value: { count: 7, total: 7, nextOffset: null } });
  });

  test("keeps search small with large schemas while selected descriptions remain complete", async () => {
    let invoked = 0;
    const description = "  Search records.\n  " + "x".repeat(200) + " ";

    const catalog = ToolCatalog.create({
      "records.search": {
        description,
        inputSchema: { type: "object", description: "x".repeat(300_000) + "schema end" },
        execute: () => {
          invoked++;

          return ToolResult.success();
        },
      },
    });

    const sandbox = new CodeExecutor({
      tools: createDiscoveryTools(catalog),
      maxOutputBytes: 1024,
    });

    const report = await sandbox.execute(`
      const page = await tools.searchTools({ query: "records" });
      const selected = await tools.describeTool({ name: page.tools[0].name });
      return { page, description: selected.description, schemaLength: selected.inputSchema.description.length,
        schemaEnd: selected.inputSchema.description.endsWith("schema end") };
    `);

    expect(report.result).toEqual({
      ok: true,
      value: {
        page: {
          tools: [
            { name: "records.search", description: "Search records. " + "x".repeat(183) + "…" },
          ],
          total: 1,
          nextOffset: null,
        },
        description,
        schemaLength: 300_010,
        schemaEnd: true,
      },
    });
    expect(invoked).toBe(0);
  });

  test("discovers descriptive schema metadata and invokes the selected named tool", async () => {
    const received: unknown[] = [];

    const catalog = ToolCatalog.create({
      "billing.listInvoices": {
        description: "List customer invoices",
        inputSchema: {
          type: "object",
          required: ["customerId"],
          properties: { customerId: { type: "string" } },
        },
        execute: (args) => {
          received.push(args);

          return ToolResult.success([{ id: "invoice-1", total: 42 }]);
        },
      },
    });

    const sandbox = new CodeExecutor({
      tools: { ...catalog.tools, ...createDiscoveryTools(catalog) },
    });

    const report = await sandbox.execute(`
      const matches = await tools.searchTools({ query: "customer invoices" });
      const description = await tools.describeTool({ name: matches.tools[0].name });
      return {
        required: description.inputSchema.required,
        invoices: await tools[matches.tools[0].name]({ customerId: 123 }),
      };
    `);

    // Manually supplied JSON Schema describes input; the callback owns validation.
    expect(received).toEqual([{ customerId: 123 }]);
    expect(report.result).toEqual({
      ok: true,
      value: { required: ["customerId"], invoices: [{ id: "invoice-1", total: 42 }] },
    });
    expect(report.calls.map((call) => call.name)).toEqual([
      "searchTools",
      "describeTool",
      "billing.listInvoices",
    ]);
  });

  test("returns a public failure when describing an unknown tool", () => {
    const discovery = createDiscoveryTools(ToolCatalog.create({}));

    const result = discovery.describeTool({ name: "missing" });

    expect(result).toEqual(ToolResult.failure("Tool not found in this catalog."));
  });

  test("returns an empty successful result when discovery has no matches", () => {
    const discovery = createDiscoveryTools(ToolCatalog.create({}));

    const result = discovery.searchTools({ query: "unmatched" });

    expectTypeOf<Extract<typeof result, { ok: true }>["value"]>().toMatchTypeOf<ToolSearchPage>();
    expect(result).toEqual({ ok: true, value: { tools: [], total: 0, nextOffset: null } });
  });

  test("lets the app choose discovery names without replacing a catalog tool", async () => {
    const catalog = ToolCatalog.create({
      searchTools: { description: "Application tool", execute: () => ToolResult.success(42) },
    });

    const discovery = createDiscoveryTools(catalog);

    const sandbox = new CodeExecutor({
      tools: { ...catalog.tools, findTools: discovery.searchTools },
    });

    const report = await sandbox.execute(`return {
      value: await tools.searchTools(),
      names: (await tools.findTools({ query: "application" })).tools.map(tool => tool.name),
    };`);

    expect(report.result).toEqual({ ok: true, value: { value: 42, names: ["searchTools"] } });
  });
});

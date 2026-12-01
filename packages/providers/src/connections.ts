import { randomUUID } from "node:crypto";
import { FixtureStore, ProviderError } from "./store.js";

export type Connection = { id: string; app: "fixture-inbox"; status: "connected" | "revoked" };
export type DraftApproval = {
  id: string;
  connectionId: string;
  operationId: string;
  summary: string;
  status: "pending" | "approved" | "denied" | "stale";
};
type Draft = { operationId: string; subject: string; body: string };
type Account = {
  connection: Connection;
  pending: { approval: DraftApproval; draft: Draft }[];
  drafts: Draft[];
};

/** Fixture-only account brokerage. Owner and account identity come from trusted API auth. */
export class ConnectionService {
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(private readonly store: FixtureStore) {}

  /** A per-owner serialized transaction avoids racing approval and revoke/reconnect. */
  private transaction<T>(ownerId: string, task: (account: Account | undefined) => Promise<T>): Promise<T> {
    const result = (this.queues.get(ownerId) ?? Promise.resolve()).then(async () =>
      task(await this.store.read<Account>("accounts", ownerId)));
    const settled = result.catch(() => {});
    this.queues.set(ownerId, settled);
    void settled.then(() => { if (this.queues.get(ownerId) === settled) this.queues.delete(ownerId); });
    return result;
  }

  async list(ownerId: string): Promise<Connection[]> {
    return this.transaction(ownerId, async account => account ? [account.connection] : []);
  }

  /** Connecting the fixture account is explicit; credentials are never accepted here. */
  async connect(ownerId: string): Promise<Connection> {
    return this.transaction(ownerId, async account => {
      const connection: Connection = account?.connection.status === "connected"
        ? account.connection
        : { id: randomUUID(), app: "fixture-inbox", status: "connected" };
      if (account && connection.id === account.connection.id) return connection;
      await this.store.write<Account>("accounts", ownerId, {
        connection, drafts: account?.drafts ?? [], pending: account?.pending ?? [],
      });
      return connection;
    });
  }

  private requireConnection(account: Account | undefined, connectionId: string): Account {
    if (!account || account.connection.id !== connectionId) throw new ProviderError(404, "Connection not found");
    if (account.connection.status === "revoked") throw new ProviderError(409, "Connection revoked; reconnect account");
    return account;
  }

  async revoke(ownerId: string, connectionId: string): Promise<Connection> {
    return this.transaction(ownerId, async account => {
      const current = this.requireConnection(account, connectionId);
      current.connection.status = "revoked";
      for (const pending of current.pending) {
        if (pending.approval.status === "pending") pending.approval.status = "stale";
      }
      await this.store.write("accounts", ownerId, current);
      return current.connection;
    });
  }

  async read(ownerId: string, connectionId: string): Promise<{ messages: {subject: string; body: string}[]; drafts: Draft[] }> {
    return this.transaction(ownerId, async account => {
      const current = this.requireConnection(account, connectionId);
      return {
        messages: [{ subject: "Welcome to the fixture inbox", body: "This test message is not from an external account." }],
        drafts: current.drafts,
      };
    });
  }

  /** Never mutates the simulated inbox before approval, and deduplicates operation IDs. */
  async requestDraft(ownerId: string, connectionId: string, draft: Draft): Promise<DraftApproval> {
    if (!draft.operationId || draft.operationId.length > 128 || !draft.subject || draft.subject.length > 512 || typeof draft.body !== "string" || draft.body.length > 10_000) {
      throw new ProviderError(400, "Invalid draft");
    }
    return this.transaction(ownerId, async account => {
      const current = this.requireConnection(account, connectionId);
      const existing = current.pending.find(p => p.approval.operationId === draft.operationId);
      if (existing) {
        if (existing.draft.subject !== draft.subject || existing.draft.body !== draft.body) {
          throw new ProviderError(409, "Operation ID already used with a different payload");
        }
        return existing.approval;
      }
      const approval: DraftApproval = {
        id: randomUUID(), connectionId, operationId: draft.operationId,
        summary: "Create draft: " + draft.subject, status: "pending",
      };
      current.pending.push({ approval, draft: { ...draft } });
      await this.store.write("accounts", ownerId, current);
      return approval;
    });
  }

  /** Approval and mutation share one atomic local write; external providers need reconciliation. */
  async respondApproval(ownerId: string, approvalId: string, decision: "approve" | "deny"): Promise<DraftApproval> {
    return this.transaction(ownerId, async account => {
      const pending = account?.pending.find(p => p.approval.id === approvalId);
      if (!account || !pending) throw new ProviderError(404, "Approval not found");
      if (pending.approval.status !== "pending") throw new ProviderError(409, "Approval no longer pending");
      this.requireConnection(account, pending.approval.connectionId);
      pending.approval.status = decision === "approve" ? "approved" : "denied";
      if (decision === "approve") account.drafts.push(pending.draft);
      await this.store.write("accounts", ownerId, account);
      return pending.approval;
    });
  }
}

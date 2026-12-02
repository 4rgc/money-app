import { createApiTransport } from "./transport.ts"
import { array, ContractError, object } from "./contract.ts"
import { canonicalPayload, parseReceipt, payloadHash } from "./planning.ts"
import { allocationMatches, groupMatches, parseAllocationSet, parseGroup, parseReimbursements, type GroupPayload, type ReimbursementPayload } from "./planning-records.ts"
import { operationId } from "./accounts.ts"
export function createPlanningRecordsClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  async function save<T>(path: string, payload: GroupPayload | ReimbursementPayload, kind: "group" | "reimbursement", parse: (value: unknown) => T) {
    operationId(payload.operation_id)
    const hash = await payloadHash(payload)
    return transport.post(path, value => {
      const item = object(value), receipt = parseReceipt(item.receipt), result = parse(item.result)
      if (receipt.operation_id !== payload.operation_id || receipt.kind !== kind ||
          receipt.payload_hash !== hash || canonicalPayload(receipt.result) !== canonicalPayload(item.result)) throw new ContractError()
      return { result, receipt }
    }, payload)
  }
  return {
    groups: () => transport.get("/api/plans/groups", value => array(object(value).groups, parseGroup)),
    saveGroup: (payload: GroupPayload) => save("/api/plans/groups", payload, "group", value => {
      const result = parseGroup(value)
      if (!groupMatches(result, payload)) throw new ContractError()
      return result
    }),
    reimbursements: (incoming: number, offset = 0, limit = 20) => transport.get(`/api/reimbursements?incoming_transaction_id=${incoming}&offset=${offset}&limit=${limit}`, value => {
      const result = parseReimbursements(value)
      if (result.incoming_transaction?.id !== incoming ||
          result.reimbursements.some(row => row.incoming_transaction_id !== incoming) ||
          result.candidate_offset !== offset || result.candidate_limit !== limit || result.candidates.length > limit) throw new ContractError()
      return result
    }),
    saveReimbursement: (payload: ReimbursementPayload) => save("/api/reimbursements", payload, "reimbursement", value => {
      const result = parseAllocationSet(value)
      if (!allocationMatches(result, payload)) throw new ContractError()
      return result
    }),
  }
}

import assert from "node:assert/strict"
import { test } from "node:test"
import { RemovedControlFocus } from "../src/features/imports/focus-return.ts"

test("focus returns only once after the activated control disappears", () => {
  const focus = new RemovedControlFocus<string>()
  focus.begin("submit", "account")
  assert.equal(focus.take("submit", () => true), null)
  assert.equal(focus.take(null, () => false), "account")
  assert.equal(focus.take(null, () => false), null)
  focus.begin("reveal", "name")
  assert.equal(focus.take("reveal", () => false), "name")
})

test("newer pointer/focus intent or Tab, window blur and unmount cancellation prevent restoration", () => {
  const focus = new RemovedControlFocus<string>()
  focus.begin("submit", "account")
  focus.interaction("submit")
  assert.equal(focus.take(null, () => false), "account")
  focus.begin("submit", "account")
  focus.interaction("newer choice")
  assert.equal(focus.take(null, () => false), null)
  focus.begin("submit", "account")
  focus.cancel()
  assert.equal(focus.take(null, () => false), null)
})

test("an unrelated active element prevents restoration even without an observed interaction", () => {
  const focus = new RemovedControlFocus<string>()
  focus.begin("submit", "account")
  assert.equal(focus.take("newer focused element", () => false), null)
  assert.equal(focus.take(null, () => false), null)
})

test("explicit settled recovery restores a still-mounted control only once, never during pending checks", () => {
  const focus = new RemovedControlFocus<string>()
  focus.begin("check saved creation", "account")
  assert.equal(focus.take(null, () => true), null)
  assert.equal(focus.takeSettled(null), "account")
  assert.equal(focus.takeSettled(null), null)
})

test("settled recovery respects newer intent and unrelated active focus", () => {
  const focus = new RemovedControlFocus<string>()
  focus.begin("retry creation", "account")
  focus.interaction("newer destination")
  assert.equal(focus.takeSettled(null), null)
  focus.begin("check creation", "account")
  assert.equal(focus.takeSettled("newer focused control"), null)
  focus.begin("check creation", "account")
  focus.cancel()
  assert.equal(focus.takeSettled(null), null)
})

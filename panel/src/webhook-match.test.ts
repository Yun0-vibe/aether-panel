import assert from "node:assert/strict";
import test from "node:test";
import { eventMatches } from "./webhook-match.js";

test("webhook event patterns support wildcards", () => {
  const events = "server.*,backup.restore,user.login";
  assert.equal(eventMatches("server.power", events), true);
  assert.equal(eventMatches("backup.restore", events), true);
  assert.equal(eventMatches("user.login", events), true);
  assert.equal(eventMatches("user.register", events), false);
  assert.equal(eventMatches("database.create", events), false);
});

test("webhook event matching is case-insensitive and ignores blanks", () => {
  assert.equal(eventMatches("SERVER.DELETE", " server.*, ,backup.* "), true);
  assert.equal(eventMatches("anything", ""), false);
});

// Copyright 2026 The Bazel Authors. All rights reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import * as assert from "assert";
import { DebugEventDecoder } from "../src/debug-adapter/debug_event_decoder";
import { skylark_debugging } from "../src/protos";

const { DebugEvent } = skylark_debugging;

describe("DebugEventDecoder", () => {
  const paused = DebugEvent.create({
    threadPaused: {
      thread: {
        id: 4019,
        name: "test-thread",
        pauseReason: skylark_debugging.PauseReason.HIT_BREAKPOINT,
        // Make the message large enough to have a multi-byte length prefix.
        location: {
          path: "/workspace/" + "a".repeat(130) + ".bzl",
          lineNumber: 42,
        },
      },
    },
  });
  const reply = DebugEvent.create({
    sequenceNumber: 1,
    startDebugging: {},
  });
  const encode = (event: skylark_debugging.DebugEvent) =>
    Buffer.from(DebugEvent.encodeDelimited(event).finish());

  it("waits for the full pause event at every split point", () => {
    const bytes = encode(paused);
    assert.ok(bytes[0] >= 128);
    for (let split = 1; split < bytes.length; split++) {
      const decoder = new DebugEventDecoder();
      assert.deepStrictEqual(decoder.push(bytes.subarray(0, split)), []);
      const events = decoder.push(bytes.subarray(split));
      assert.deepStrictEqual(
        events.map((event) => event.toJSON()),
        [paused.toJSON()],
        `split at byte ${split}`,
      );
    }
  });

  it("retains a partial frame after complete messages", () => {
    const decoder = new DebugEventDecoder();
    const bytes = encode(paused);
    const prefix = Buffer.concat([encode(reply), bytes, bytes.subarray(0, 3)]);
    assert.deepStrictEqual(
      decoder.push(prefix).map((event) => event.toJSON()),
      [reply.toJSON(), paused.toJSON()],
    );
    assert.deepStrictEqual(
      decoder.push(bytes.subarray(3)).map((event) => event.toJSON()),
      [paused.toJSON()],
    );
  });

  it("keeps decoding after a malformed message body", () => {
    const errors: unknown[] = [];
    const decoder = new DebugEventDecoder((error) => errors.push(error));
    // A one-byte body with an unterminated protobuf tag.
    const malformed = Buffer.from([1, 128]);
    const bytes = Buffer.concat([encode(reply), malformed, encode(paused)]);
    assert.deepStrictEqual(
      decoder.push(bytes).map((event) => event.toJSON()),
      [reply.toJSON(), paused.toJSON()],
    );
    assert.deepStrictEqual(decoder.push(Buffer.alloc(0)), []);
    assert.strictEqual(errors.length, 1);
  });
});

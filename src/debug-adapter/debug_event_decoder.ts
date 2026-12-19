// Copyright 2018 The Bazel Authors. All rights reserved.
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

import * as protobuf from "protobufjs";
import { skylark_debugging } from "../protos";

/** Decodes length-prefixed debug events from an arbitrarily chunked TCP stream. */
export class DebugEventDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  public constructor(private onDecodeError?: (error: unknown) => void) {}

  public push(chunk: Buffer): skylark_debugging.DebugEvent[] {
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    const reader = protobuf.Reader.create(this.buffer);
    const events: skylark_debugging.DebugEvent[] = [];
    let offset = 0;
    while (offset < reader.len) {
      let length: number;
      try {
        length = reader.uint32();
      } catch (error) {
        if (!(error instanceof RangeError)) {
          throw error;
        }
        // The length prefix itself can be split across chunks.
        break;
      }
      const end = reader.pos + length;
      if (end > reader.len) {
        break;
      }

      try {
        events.push(
          skylark_debugging.DebugEvent.decode(
            this.buffer.subarray(reader.pos, end),
          ),
        );
      } catch (error) {
        // This frame is complete, so its length gives us the next boundary.
        this.onDecodeError?.(error);
      }
      offset = end;
      reader.pos = end;
    }

    // Only drop bytes through the last complete frame, even if the reader
    // consumed part of the next frame's length prefix.
    this.buffer = this.buffer.subarray(offset);
    return events;
  }
}

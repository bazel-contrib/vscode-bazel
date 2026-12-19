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

import { EventEmitter } from "events";
import * as net from "net";
import { skylark_debugging } from "../protos";
import { DebugEventDecoder } from "./debug_event_decoder";

/**
 * Manages the connection between the debug adapter and the debugging server
 * running in Bazel.
 *
 * This class acts as a Node event emitter for asynchronous events from the
 * server, and provides a Promise-based API for handling responses from
 * requests.
 */
export class BazelDebugConnection extends EventEmitter {
  /** The socket used to connect to the debugging server in Bazel. */
  private socket: net.Socket | null = null;

  private readonly decoder: DebugEventDecoder;

  /**
   * A monotonically increasing sequence number used to uniquely identify
   * requests.
   */
  private sequenceNumber = 1;

  /**
   * Keeps track of promises for responses that have not yet been received from
   * the server.
   *
   * When the debug adapter sends a request to Bazel, a promise for the response
   * is created and the resolve function for that promise is stored in this map,
   * keyed by the sequence number of the request. Then, when the response with
   * the matching sequence number is received from the server, we can look up
   * the resolver, call it, and continue execution of the client code waiting on
   * the promise.
   */
  private pendingResolvers = new Map<
    string,
    (event: skylark_debugging.IDebugEvent) => void
  >();

  /**
   * Initializes a new debug connection and connects to the server.
   *
   * @param host The host name to connect to.
   * @param port The port number to connect to.
   */
  public constructor(
    host: string,
    port: number,
    private logger: (message: string, ...objects: object[]) => void,
  ) {
    super();

    this.decoder = new DebugEventDecoder((error) => {
      this.logger(`Skipping malformed Bazel debug event: ${String(error)}`);
    });
    this.tryToConnect(host, port);
  }

  /**
   * Sends a request to the Bazel debug server and returns a promise for its
   * response.
   *
   * @param options The options for the request. The sequence number will be
   * populated by this method.
   * @returns A {@code Promise} for the response to the request.
   */
  public sendRequest(
    options: skylark_debugging.IDebugRequest,
  ): Promise<skylark_debugging.IDebugEvent> {
    if (!this.socket) {
      return Promise.reject(
        new Error("Not connected to the Bazel debug server."),
      );
    }

    const sequenceNumber = this.sequenceNumber++;
    options.sequenceNumber = sequenceNumber;

    const promise = new Promise<skylark_debugging.IDebugEvent>((resolve) => {
      this.pendingResolvers.set(sequenceNumber.toString(), resolve);
    });

    const request = skylark_debugging.DebugRequest.create(options);

    const writer = skylark_debugging.DebugRequest.encodeDelimited(request);
    const bytes = writer.finish();
    this.socket.write(bytes);

    return promise;
  }

  /**
   * Makes an attempt to connect to the Bazel debug server.
   *
   * If the connection is not successful (for example, if Bazel is still
   * starting up and has not opened the socket yet), this function will wait one
   * second and make another attempt, up to a total of five attempts. If the
   * fifth attempt is unsuccessful, an error will be thrown.
   *
   * @param host The host name to connect to.
   * @param port The port number to connect to.
   * @param attempt The number of the attempt being made. Defaults to 1.
   */
  private tryToConnect(host: string, port: number, attempt: number = 1) {
    const socket = new net.Socket()
      .on("connect", () => {
        this.socket = socket;
        socket.on("data", (chunk) => {
          this.consumeChunk(chunk);
        });
        this.emit("connect");
      })
      .on("error", (error) => {
        if (attempt <= 5) {
          setTimeout(() => {
            this.tryToConnect(host, port, attempt + 1);
          }, 1000);
        } else {
          this.logger(
            "Could not connect to Bazel debug server after 5 seconds",
          );
          // TODO(allevato): Improve the error case.
          throw error;
        }
      });
    socket.connect(port, host);
  }

  /** Routes complete messages, leaving partial messages buffered for the next chunk. */
  private consumeChunk(chunk: Buffer) {
    for (const event of this.decoder.push(chunk)) {
      // Protobuf represents sequence numbers as either numbers or Long objects.
      const sequenceNumber = event.sequenceNumber.toString();
      if (sequenceNumber === "0") {
        this.emit("event", event);
      } else {
        const handler = this.pendingResolvers.get(sequenceNumber);
        if (handler) {
          this.pendingResolvers.delete(sequenceNumber);
          handler(event);
        }
      }
    }
  }
}

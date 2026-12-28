// SPDX-License-Identifier: Apache-2.0
// Upstream print_tool: Copyright 2026 Alex Coster.
// Adapted to JavaScript and Web Bluetooth by acidobinario, with browser-specific
// notification handling, response promises, MTU limits and logging.
// License and attribution: ../licenses/print_tool/LICENSE and NOTICE.
// Upstream licensed source: https://github.com/acoster/print_tool/blob/91f3860c86910475b47af1f901e7a047a3582c9a/print_image.py
//
// HPLPP (HP Lightweight Print Protocol) client for the PrintMaker BLE printer.
//
// This is a browser/Web Bluetooth port of the reverse-engineered protocol from
// the acoster/print_tool Python CLI (print_image.py). Command codes, UUIDs,
// byte offsets/endianness, and framing all mirror that script exactly, since
// the printer firmware is fixed and expects this exact wire format.

export const SERVICE_UUID = "6822d239-7b61-4718-bdc1-189221946209";
export const TX_CHAR_UUID = "6822d239-7b61-4718-bdc1-de55b3f9051e";
export const RX_CHAR_UUID = "6822d239-7b61-4718-bdc1-772fa9983658";
export const PAIRING_CHAR_UUID = "6822d239-7b61-4718-bdc1-3dd5acdd2eee";

export const ERROR_CODES = {
  1: "UNSPECIFIED_ERROR",
  2: "TRANSPORT_ERROR",
  3: "UNAUTHORIZED_ERROR",
  4: "COMMAND_NOT_SUPPORTED_ERROR",
  5: "NOT_FOUND_ERROR",
  6: "INVALID_ARGUMENTS_ERROR",
  7: "INVALID_LENGTH_ERROR",
  8: "ILLEGAL_STATE_ERROR",
  9: "INSUFFICIENT_RESOURCES_ERROR",
  10: "IF_MISMATCH_ERROR",
  11: "CHECK_FAILED_ERROR",
  12: "NOT_ALLOWED_ERROR",
  13: "TIMEOUT_ERROR",
  14: "MALFORMED_MESSAGE_ERROR",
  15: "OPERATION_NOT_SUPPORTED_ERROR",
  16: "OPERATION_FAILED_ERROR",
  17: "BATTERY_LOW_ERROR",
  18: "RETRY_ERROR",
};

export const PRINT_STATUS_LABELS = {
  1: "Idle",
  2: "Preparing",
  3: "Out of Paper",
  4: "Paper Jam",
  5: "Calibrating",
  6: "Tray Open",
  7: "Printing",
  8: "Overheating",
  9: "Feed Path Obstructed",
  10: "Out of Supplies",
  11: "No Supplies Detected",
  12: "No Tray",
  13: "Tray Misaligned",
  14: "Unrecoverable Error",
  15: "Battery Critical",
  16: "Paper Pick Failed",
  17: "Multiple Pages Picked",
};

export const BATTERY_STATUS_LABELS = {
  1: "In Use (Discharging)",
  2: "Charging",
  3: "Heat Protection",
  4: "Battery Error",
};

export const SUPPLY_TYPE_LABELS = {
  1: "Toppan Ink Cartridge",
  255: "Unrecognized / None",
};

export const CAP_STATUS_LABELS = {
  0: "Capped (Cover Closed)",
  1: "Uncapped (Cover Open)",
};

export const QUEUE_STATUS_LABELS = {
  1: "Empty",
  2: "Full",
  3: "Paused",
  4: "Populated",
  5: "Error",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The Web Bluetooth API has no way to query the OS's actual negotiated ATT
// MTU (unlike bleak's client.mtu_size on macOS). We trust the printer's
// self-reported MTU from the 0x0B handshake response but clamp it to a
// conservative ceiling, then fall back further if a write ever fails.
const MTU_CEILING = 100;
const MTU_FALLBACK = 20;

export class ProtocolError extends Error {
  constructor(message, errorCode) {
    super(message);
    this.name = "ProtocolError";
    this.errorCode = errorCode;
  }
}

export class HPLPPClient {
  constructor(txChar, rxChar, { onLog } = {}) {
    this.txChar = txChar;
    this.rxChar = rxChar;
    this.onLog = onLog || (() => {});
    this.mtu = MTU_FALLBACK;
    this.maxTargetMsgSize = 4096;
    this.upstreamAckPeriod = 0;
    this._receiveBuffer = [];
    this._expectedSeq = 1;
    this._pending = new Map(); // cmdCode -> { resolve, reject, timer }
  }

  log(level, msg) {
    this.onLog(level, msg);
  }

  // --- Reassembly / dispatch -------------------------------------------

  handleNotification(event) {
    const data = new Uint8Array(event.target.value.buffer);
    if (data.length === 0) return;

    const header = data[0];
    if (header === 0) {
      // Downstream ACK, nothing to do.
      return;
    }

    const seq = header & 0x7f;
    const isLast = Boolean(header & 0x80);
    const payload = data.subarray(1);

    if (seq === this._expectedSeq) {
      this._receiveBuffer.push(...payload);
      this._expectedSeq += 1;

      if (isLast) {
        const assembled = Uint8Array.from(this._receiveBuffer);
        this._receiveBuffer = [];
        this._expectedSeq = 1;
        this._processMessage(assembled);
      }
    } else {
      this.log(
        "warning",
        `Sequence mismatch: expected ${this._expectedSeq}, got ${seq}. Resetting buffer.`
      );
      this._receiveBuffer = [];
      this._expectedSeq = 1;
    }
  }

  _processMessage(message) {
    if (message.length === 0) return;
    const cmdCode = message[0];
    const payload = message.subarray(1);

    if (cmdCode === 1) {
      // ERROR command from the printer.
      const failedCmd = payload.length > 0 ? payload[0] : 0;
      const errCode = payload.length > 1 ? payload[1] : 0;
      const errStr = ERROR_CODES[errCode] || `UNKNOWN (${errCode})`;
      this.log(
        "error",
        `Printer returned ERROR response for command ${failedCmd}: ${errStr}`
      );

      let expectedRsp = failedCmd + 1;
      // Special case mapping for WR_JOB_PROP_REQ (48 -> 49).
      if (failedCmd === 48) expectedRsp = 49;

      const pending = this._pending.get(expectedRsp);
      if (pending) {
        this._pending.delete(expectedRsp);
        clearTimeout(pending.timer);
        pending.reject(new ProtocolError(`Printer returned error status: ${errStr}`, errCode));
      }
      return;
    }

    const pending = this._pending.get(cmdCode);
    if (pending) {
      this._pending.delete(cmdCode);
      clearTimeout(pending.timer);
      pending.resolve(payload);
    }
  }

  // --- Sending -----------------------------------------------------------

  async sendAndWait(cmdCode, waitCmdCode, payload = new Uint8Array(), timeoutMs = 10000) {
    const responsePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(waitCmdCode);
        resolve(null); // Mirrors the Python client's timeout -> None behavior.
      }, timeoutMs);
      this._pending.set(waitCmdCode, { resolve, reject, timer });
    });

    await this.sendMessage(cmdCode, payload);
    return responsePromise;
  }

  async sendMessage(cmdCode, payload = new Uint8Array()) {
    const msg = new Uint8Array(1 + payload.length);
    msg[0] = cmdCode;
    msg.set(payload, 1);

    let seq = 1;
    let i = 0;
    while (i < msg.length) {
      const rem = msg.length - i;
      const chunkSize = this.mtu - 1;
      let header, chunk, advance;

      if (rem <= chunkSize) {
        header = seq | 0x80;
        chunk = msg.subarray(i);
        advance = msg.length - i;
      } else {
        header = seq;
        chunk = msg.subarray(i, i + chunkSize);
        advance = chunkSize;
      }

      const packet = new Uint8Array(1 + chunk.length);
      packet[0] = header;
      packet.set(chunk, 1);

      await this._writeChunk(packet);

      i += advance;
      seq += 1;
      // Small delay between writes so the printer's BLE chip can keep up.
      await sleep(5);
    }
  }

  async _writeChunk(packet) {
    try {
      await this.txChar.writeValueWithResponse(packet);
    } catch (err) {
      if (this.mtu > MTU_FALLBACK) {
        this.log(
          "warning",
          `Write failed at MTU ${this.mtu} (${err.message || err}). Falling back to MTU ${MTU_FALLBACK} and retrying.`
        );
        this.mtu = MTU_FALLBACK;
        // The packet itself was already sized for the old MTU and may now
        // exceed the new ceiling; only retry directly if it still fits.
        if (packet.length <= this.mtu) {
          await this.txChar.writeValueWithResponse(packet);
          return;
        }
      }
      throw err;
    }
  }

  // --- Handshake -----------------------------------------------------------

  async performHandshake() {
    this.log("info", "Subscribing to printer notifications...");
    await this.rxChar.startNotifications();
    this.rxChar.addEventListener("characteristicvaluechanged", (e) => this.handleNotification(e));

    // Give the OS BLE stack a brief moment to settle the notification setup.
    await sleep(500);

    this.log("info", "Negotiating protocol handshake...");
    const response = await this.sendAndWait(0x0a, 0x0b, new Uint8Array([0x01, 0x00]), 10000);
    if (!response) {
      throw new Error("No response to interface configuration request.");
    }

    const view = new DataView(response.buffer, response.byteOffset, response.byteLength);
    const mtu = view.getUint16(1, true);
    const upstreamAck = response[3];

    this.mtu = Math.min(mtu, MTU_CEILING);
    this.upstreamAckPeriod = upstreamAck;
    this.log(
      "info",
      `Handshake parsed printer MTU: ${mtu}. Operating MTU (browser-clamped): ${this.mtu}`
    );

    this.log("info", "Performing connection setup...");
    const connSetupPayload = new Uint8Array([0x00, 0x10]); // maxHostMessageSize = 4096
    const connRsp = await this.sendAndWait(0x24, 0x25, connSetupPayload, 10000);
    if (!connRsp) {
      throw new Error("No response to connection setup request.");
    }

    const connView = new DataView(connRsp.buffer, connRsp.byteOffset, connRsp.byteLength);
    this.maxTargetMsgSize = connView.getUint16(0, true);
    const securityLevel = connRsp[2];
    this.log(
      "success",
      `Connection setup complete. Max Target Message Size: ${this.maxTargetMsgSize}, Security Level: ${securityLevel}`
    );
  }

  // --- Status --------------------------------------------------------------

  _readVariableLength(data, offset) {
    let val = 0;
    let shift = 0;
    for (;;) {
      const b = data[offset];
      offset += 1;
      val |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return [val, offset];
  }

  _readString(data, offset) {
    const [length, newOffset] = this._readVariableLength(data, offset);
    offset = newOffset;
    const bytes = data.subarray(offset, offset + length);
    offset += length;
    const str = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return [str, offset];
  }

  async readStatus() {
    const fields = [1, 2, 3, 4, 5, 6, 10, 11, 14];
    const payload = Uint8Array.from(fields);
    this.log("info", "Reading printer status fields...");
    const response = await this.sendAndWait(0x08, 0x09, payload, 5000);
    if (!response) {
      throw new Error("No response to status request.");
    }

    const status = {};
    let offset = 0;
    const view = new DataView(response.buffer, response.byteOffset, response.byteLength);

    while (offset < response.length) {
      const fieldId = response[offset];
      offset += 1;

      switch (fieldId) {
        case 1: {
          const val = view.getUint32(offset, true);
          offset += 4;
          status.systemFlags = {
            value: val,
            timeInvalid: Boolean(val & 1),
            batteryCritical: Boolean(val & 2),
            printBusy: Boolean(val & 4),
            outOfPaper: Boolean(val & 8),
            lowOnSupplies: Boolean(val & 16),
            lowBattery: Boolean(val & 32),
          };
          break;
        }
        case 2:
          status.printStatus = response[offset];
          offset += 1;
          break;
        case 3:
          status.batteryLevel = response[offset];
          offset += 1;
          break;
        case 4:
          status.printProgress = response[offset];
          offset += 1;
          break;
        case 5:
          status.currentJob = view.getUint16(offset, true);
          offset += 2;
          break;
        case 6:
          status.batteryStatus = response[offset];
          offset += 1;
          break;
        case 7:
          status.queueStatus = response[offset];
          offset += 1;
          break;
        case 8:
          status.currentJobCopyProgress = response[offset];
          offset += 1;
          break;
        case 9:
          status.numberOfHosts = response[offset];
          offset += 1;
          break;
        case 10:
          status.supplyType = response[offset];
          offset += 1;
          break;
        case 11:
          status.supplyLevel = response[offset];
          offset += 1;
          break;
        case 12:
          status.supplyVersion = view.getUint16(offset, true);
          offset += 2;
          break;
        case 13: {
          const [val, newOffset] = this._readString(response, offset);
          status.supplySelectability = val;
          offset = newOffset;
          break;
        }
        case 14:
          status.capStatus = response[offset];
          offset += 1;
          break;
        default:
          this.log("warning", `Unknown status field code received: ${fieldId}`);
          offset = response.length; // Stop parsing, mirrors the Python `break`.
          break;
      }
    }

    return status;
  }

  // --- Print -----------------------------------------------------------

  async printImage(jpegBytes, copies = 1, onProgress) {
    const fileLen = jpegBytes.length;

    this.log("info", `Initializing print job. Sending JPEG size: ${fileLen} bytes...`);
    const startPayload = new Uint8Array(5);
    startPayload[0] = 0x01;
    new DataView(startPayload.buffer).setUint32(1, fileLen, true);

    const startRsp = await this.sendAndWait(0x0c, 0x0d, startPayload, 10000);
    if (!startRsp) {
      throw new Error("Failed to start print: No response received.");
    }

    const fileHandle = startRsp[0];
    const jobId = new DataView(startRsp.buffer, startRsp.byteOffset, startRsp.byteLength).getUint16(1, true);
    this.log("info", `Job created. ID: ${jobId}, Handle: ${fileHandle}`);

    const propPayload = new Uint8Array(4);
    new DataView(propPayload.buffer).setUint16(0, jobId, true);
    propPayload[2] = 0x03;
    propPayload[3] = copies;

    const propRsp = await this.sendAndWait(0x30, 0x31, propPayload, 5000);
    if (propRsp === null) {
      throw new Error("Failed to set print job properties.");
    }

    const chunkSize = this.maxTargetMsgSize - 2;
    let sentBytes = 0;

    this.log("info", "Streaming print data to the printer...");
    while (sentBytes < fileLen) {
      const chunk = jpegBytes.subarray(sentBytes, sentBytes + chunkSize);
      const writePayload = new Uint8Array(1 + chunk.length);
      writePayload[0] = fileHandle;
      writePayload.set(chunk, 1);

      const writeRsp = await this.sendAndWait(0x0e, 0x0f, writePayload, 10000);
      if (!writeRsp) {
        throw new Error(`File write timed out at byte ${sentBytes}/${fileLen}`);
      }

      const status = writeRsp[1];
      const recLen = new DataView(writeRsp.buffer, writeRsp.byteOffset, writeRsp.byteLength).getUint32(2, true);

      if (status === 1) {
        sentBytes = recLen;
        if (onProgress) onProgress(sentBytes, fileLen);
      } else if (status === 2) {
        if (onProgress) onProgress(fileLen, fileLen);
        this.log("success", "Print job fully completed!");
        return;
      } else if (status === 3) {
        throw new Error("Print job cancelled by printer.");
      } else if (status === 4) {
        throw new Error("Print job failed on printer.");
      } else {
        throw new Error(`Unknown printer status code: ${status}`);
      }
    }
  }
}

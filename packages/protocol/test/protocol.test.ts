import { describe, expect, it } from "vitest";
import {
  buildMessage,
  buildSetUserFields,
  decodeCardNumber,
  decodeFingerMask,
  decodeUserName,
  encodeCardNumber,
  encodeUserName,
  formatDeviceTime,
  normalizeAttendStatus,
  parseDeviceTime,
  parseDeviceUser,
  parseMessage,
  ProtocolError,
} from "../src/index.js";

const DHAKA = { utcOffsetMinutes: 360 };
const UTC = { utcOffsetMinutes: 0 };

describe("xml", () => {
  it("parses a flat message and trims padded values like the vendor docs show", () => {
    const fields = parseMessage(
      '<?xml version="1.0"?>\n<Message>\n  <Response> SetUserData </Response>\n  <UserID>12</UserID>\n  <Card></Card>\n</Message>',
    );
    expect(fields).toEqual({ Response: "SetUserData", UserID: "12", Card: "" });
  });

  it("strips zero-width spaces copied from the PDF", () => {
    expect(parseMessage("<Message>​<Request>Login</Request></Message>").Request).toBe("Login");
  });

  it("keeps numeric-looking values as strings (no lost leading zeros)", () => {
    expect(parseMessage("<Message><PWD>012345</PWD></Message>").PWD).toBe("012345");
  });

  it("rejects input without a Message root", () => {
    expect(() => parseMessage("<Foo/>")).toThrow(ProtocolError);
    expect(() => parseMessage("not xml <")).toThrow(ProtocolError);
  });

  it("builds escaped messages, skipping undefined and emptying null", () => {
    expect(buildMessage({ Request: "SetUserData", Name: "A&B<", Card: null, PWD: undefined, Enabled: true })).toBe(
      '<?xml version="1.0"?><Message><Request>SetUserData</Request><Name>A&amp;B&lt;</Name><Card></Card><Enabled>Yes</Enabled></Message>',
    );
  });

  it("refuses tag names that could inject markup", () => {
    expect(() => buildMessage({ "a><b": "x" })).toThrow(ProtocolError);
  });

  it("round-trips through build and parse", () => {
    const fields = { Request: "GetUserData", UserID: "99999999" };
    expect(parseMessage(buildMessage(fields))).toEqual(fields);
  });
});

describe("codecs (values taken from Tipsoi's device_simulator.py)", () => {
  it("decodes UTF-16LE base64 names", () => {
    const encoded = Buffer.from("Demo User", "utf16le").toString("base64");
    expect(encodeUserName("Demo User")).toBe(encoded);
    expect(decodeUserName(encoded)).toBe("Demo User");
  });

  it("round-trips Bangla names", () => {
    expect(decodeUserName(encodeUserName("মোঃ রহিম"))).toBe("মোঃ রহিম");
  });

  it("falls back to raw text when a name is not UTF-16 base64", () => {
    expect(decodeUserName("Rahim")).toBe("Rahim");
    expect(decodeUserName("")).toBe("");
  });

  it("decodes 4-byte little-endian card numbers", () => {
    expect(encodeCardNumber("1")).toBe("AQAAAA==");
    expect(decodeCardNumber("AQAAAA==")).toBe("1");
    expect(decodeCardNumber(encodeCardNumber("3735928559"))).toBe("3735928559");
  });

  it("treats an empty or zero card as no card and accepts plain decimal", () => {
    expect(decodeCardNumber("")).toBeNull();
    expect(decodeCardNumber("AAAAAA==")).toBeNull();
    expect(decodeCardNumber("394382")).toBe("394382");
  });

  it("rejects non-numeric card input", () => {
    expect(() => encodeCardNumber("12a")).toThrow(RangeError);
  });

  it("expands the finger bit mask", () => {
    expect(decodeFingerMask("5")).toEqual([0, 2]);
    expect(decodeFingerMask("")).toEqual([]);
  });
});

describe("device time", () => {
  it("parses the documented format as UTC", () => {
    expect(parseDeviceTime("2013-05-06-T11:09:30Z", UTC)?.toISOString()).toBe("2013-05-06T11:09:30.000Z");
  });

  it("parses the unpadded form a real P205 sends", () => {
    expect(parseDeviceTime("2026-12-1-T20:58:45Z", DHAKA)?.toISOString()).toBe("2026-12-01T14:58:45.000Z");
    expect(parseDeviceTime("2026-1-5-T7:05:09Z", UTC)?.toISOString()).toBe("2026-01-05T07:05:09.000Z");
  });

  it("applies the device offset when the clock runs on Bangladesh time", () => {
    expect(parseDeviceTime("2026-11-27-T09:00:00Z", DHAKA)?.toISOString()).toBe("2026-11-27T03:00:00.000Z");
  });

  it("rejects impossible dates", () => {
    expect(parseDeviceTime("2026-02-30-T09:00:00Z", UTC)).toBeNull();
    expect(parseDeviceTime("garbage", UTC)).toBeNull();
  });

  it("formats in the device's own clock", () => {
    expect(formatDeviceTime(new Date("2026-11-27T03:00:00Z"), DHAKA)).toBe("2026-11-27-T09:00:00Z");
  });
});

describe("messages", () => {
  it("normalizes attend status spellings from docs and real devices", () => {
    expect(normalizeAttendStatus("Duty On")).toBe("duty_on");
    expect(normalizeAttendStatus("DutyOff")).toBe("duty_off");
    expect(normalizeAttendStatus("???")).toBe("unknown");
  });

  it("parses a user record without keeping the PIN", () => {
    const user = parseDeviceUser({
      UserID: "1001",
      Name: encodeUserName("Demo User"),
      Privilege: "User",
      Enabled: "Yes",
      TimeSet1: "0",
      Card: "AQAAAA==",
      PWD: "123456",
      Fingers: "3",
      FaceEnrolled: "No",
    });
    expect(user).toEqual({
      userId: "1001",
      name: "Demo User",
      privilege: "User",
      department: "",
      enabled: true,
      timeSets: [0],
      card: "1",
      hasPassword: true,
      fingers: [0, 1],
      faceEnrolled: false,
    });
  });

  it("builds SetUserData, encoding name and card and allowing removal", () => {
    expect(buildSetUserFields({ userId: "7", name: "Rahim", card: "1", password: null })).toEqual({
      UserID: "7",
      Type: "Set",
      Name: encodeUserName("Rahim"),
      Privilege: undefined,
      Enabled: undefined,
      Card: "AQAAAA==",
      PWD: null,
      AllowNoCertificate: undefined,
    });
    expect(() => buildSetUserFields({ userId: "0" })).toThrow(RangeError);
  });
});

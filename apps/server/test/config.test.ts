import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", ADMIN_API_TOKEN: "x".repeat(32) };

describe("config", () => {
  it("uses PORT from hosting services when API_PORT is not set", () => {
    expect(loadConfig({ ...base, PORT: "10000" }).API_PORT).toBe(10000);
    expect(loadConfig({ ...base, PORT: "10000", API_PORT: "3000" }).API_PORT).toBe(3000);
    expect(loadConfig(base).API_PORT).toBe(3000);
  });

  it("allows turning the separate device port off", () => {
    expect(loadConfig({ ...base, DEVICE_PORT: "0" }).DEVICE_PORT).toBe(0);
    expect(loadConfig(base).DEVICE_PORT).toBe(8088);
  });

  it("validates the device path", () => {
    expect(loadConfig(base).DEVICE_PATH).toBe("/device");
    expect(() => loadConfig({ ...base, DEVICE_PATH: "device" })).toThrow(/DEVICE_PATH/);
  });

  it("refuses a short admin key", () => {
    expect(() => loadConfig({ ...base, ADMIN_API_TOKEN: "short" })).toThrow(/ADMIN_API_TOKEN/);
  });
});

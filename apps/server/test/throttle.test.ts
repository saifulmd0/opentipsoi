import { describe, expect, it } from "vitest";
import { LoginThrottle } from "../src/auth/throttle.js";

describe("LoginThrottle", () => {
  it("locks one email after 10 failures without locking colleagues on the same IP", () => {
    const t = new LoginThrottle();
    for (let i = 0; i < 10; i++) t.fail("1.2.3.4", "a@example.com");
    expect(t.retryAfter("1.2.3.4", "a@example.com")).toBeGreaterThan(0);
    expect(t.retryAfter("1.2.3.4", "b@example.com")).toBe(0);
  });

  it("locks an address that tries many accounts", () => {
    const t = new LoginThrottle();
    for (let i = 0; i < 50; i++) t.fail("1.2.3.4", `user${i}@example.com`);
    expect(t.retryAfter("1.2.3.4", "new@example.com")).toBeGreaterThan(0);
    expect(t.retryAfter("5.6.7.8", "new@example.com")).toBe(0);
  });

  it("forgets failures after the window", () => {
    const t = new LoginThrottle();
    const start = Date.now();
    for (let i = 0; i < 10; i++) t.fail("1.2.3.4", "a@example.com", start);
    expect(t.retryAfter("1.2.3.4", "a@example.com", start + 16 * 60_000)).toBe(0);
  });
});

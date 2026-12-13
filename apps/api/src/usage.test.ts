import { afterEach, expect, test, vi } from "vitest";
import { newOwnerState } from "./state.js";
import { planUsage, limitMessage, usageMeter, usageSnapshot, weeklyLimit } from "./usage.js";

const day = 86_400_000;
afterEach(() => { vi.useRealTimers(); });

test("a shared rolling quota recovers only when enough tokens expire", () => {
  vi.useFakeTimers();
  const state = newOwnerState();
  const first = usageMeter(state, "first", 100);
  const second = usageMeter(state, "second", 100);
  vi.setSystemTime(0);
  first.record(5, 5);
  vi.setSystemTime(day);
  second.check();
  second.record(70, 30);
  expect(() => first.check()).toThrow(limitMessage);
  expect(usageSnapshot(state, day, 100).nextRecovery).toBe(8 * day);
  vi.setSystemTime(7 * day);
  expect(() => second.check()).toThrow(limitMessage);
  expect(usageSnapshot(state, Date.now(), 100)).toMatchObject({input:70, output:30});
  vi.setSystemTime(8 * day);
  first.check();
  expect(usageSnapshot(state, Date.now(), 100).nextRecovery).toBeNull();
  first.record(1, 0);
  expect(state.usage).toHaveLength(1);
});

test("daily buckets count each request once and unlimited accounts still track usage", () => {
  vi.useFakeTimers();
  const state = newOwnerState();
  const meter = usageMeter(state, "bot", null);
  vi.setSystemTime(day);
  meter.record(2, 3);
  vi.setSystemTime(7 * day);
  meter.record(9, 1);
  meter.check();
  const snapshot = usageSnapshot(state, Date.now(), null);
  expect(snapshot.days.map(d => d.input + d.output)).toEqual([5,0,0,0,0,0,10]);
  expect(snapshot).toMatchObject({input:11, output:4, limit:null});
});

test("invalid plan configuration never silently disables enforcement", () => {
  expect(weeklyLimit("unlimited")).toBeNull();
  expect(weeklyLimit("123")).toBe(123);
  for (const value of ["", "0", "-5", "1.5", "none"]) expect(() => weeklyLimit(value)).toThrow();
});

test("public usage only exposes rounded plan percentages and recovery timing", () => {
  const state = newOwnerState();
  state.usage.push({at:day, botId:"a", input:12123, output:234});
  const snapshot = usageSnapshot(state, day, 100000);
  snapshot.bots.push({id:"a", name:"Writer", tokens:12357});
  const view = planUsage(snapshot);
  expect(view).toEqual({
    percent:12.3, nextRecovery:8 * day,
    days:snapshot.days.map(({end}, i) => ({end, percent:i === 6 ? 12.3 : 0})),
    bots:[{id:"a", name:"Writer", percent:12.3}],
  });
  expect(planUsage({...snapshot, limit:null})).toEqual({percent:null});
  expect(planUsage({...snapshot, limit:100000000}).percent).toBe("<0.1");
  expect(planUsage({...snapshot, limit:12358}).percent).toBe(99.9);
  expect(planUsage({...snapshot, limit:100}).percent).toBe(100);
});

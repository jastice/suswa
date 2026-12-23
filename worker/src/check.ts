// Runtime checks that narrow `unknown`, for data that comes from outside the program.
import { isObject } from "./util";

export type Check<T> = (v: unknown) => v is T;

export const isUnknown = (_v: unknown): _v is unknown => true;
export const isString = (v: unknown): v is string => typeof v === "string";
export const isNumber = (v: unknown): v is number => typeof v === "number";
export const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
export const isSafeInteger = (v: unknown): v is number => Number.isSafeInteger(v);

export function literal<T extends string | number | boolean>(expected: T): Check<T> {
  return (v): v is T => v === expected;
}

export function nullOr<T>(check: Check<T>): Check<T | null> {
  return (v): v is T | null => v === null || check(v);
}

export function arrayOf<T>(check: Check<T>): Check<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.every((x) => check(x));
}

/** An object with at least these fields. The compiler holds the checks to the fields of `T`. */
export function shape<T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v): v is T => {
    if (!isObject(v)) return false;
    for (const k in fields) if (!fields[k](v[k])) return false;
    return true;
  };
}

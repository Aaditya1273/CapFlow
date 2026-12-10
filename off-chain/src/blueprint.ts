/**
 * The CapFlow validators, read from the CIP-57 blueprint that the on-chain
 * build writes to ../blueprint/plutus.json and `scripts/bundle-blueprint.mjs`
 * inlines into `blueprint.generated.ts`.
 */
import { bundledBlueprint } from "./blueprint.generated.js";

export type Blueprint = {
  preamble?: unknown;
  definitions?: unknown;
  validators: { title: string; compiledCode: string; hash: string; [field: string]: unknown }[];
};

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** Unparameterized code of `<module>.<validator>`, e.g. `budget_window.budget_window`. */
export function validatorCode(name: string): string {
  if (!bundledBlueprint) {
    throw new Error("No blueprint bundled: run `just build` (on-chain first).");
  }
  const found = bundledBlueprint.validators.find((v) =>
    v.title.startsWith(`${name}.`),
  );
  if (!found) throw new Error(`Validator ${name} not found in the blueprint`);
  return found.compiledCode;
}

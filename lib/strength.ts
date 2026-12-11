// A combination medicine has one strength per ingredient, typed as "1000/2".
// It is stored as value "1000" with unit "mg/2mg", so it reads "1000mg/2mg"
// wherever value and unit are shown together.

const PART = /^(\d+(?:\.\d+)?)\s*([a-z%]*)$/i;

/** ("1000/2", "mg") -> 1000 + "mg/2mg"; ("125/5ml", "mg") -> 125 + "mg/5ml". Anything else is returned unchanged. */
export function combineStrength(value: string, unit: string) {
  const unchanged = { strengthValue: value, strengthUnit: unit };
  const parts = value.split("/").map((part) => part.trim().match(PART));
  const base = unit.trim().toLowerCase();
  if (parts.length < 2 || !base || base.includes("/") || parts.some((part) => !part || !(Number(part[1]) > 0))) return unchanged;
  const [first, ...rest] = parts as RegExpMatchArray[];
  return {
    strengthValue: first[1],
    strengthUnit: (first[2] || base).toLowerCase() + rest.map((part) => `/${part[1]}${(part[2] || base).toLowerCase()}`).join(""),
  };
}

/** The reverse, for showing a saved product in the form again. */
export function splitStrength(value: string, unit: string) {
  const [base, ...rest] = unit.split("/");
  const parts = rest.map((part) => part.match(PART));
  if (!rest.length || parts.some((part) => !part)) return { strengthValue: value, strengthUnit: unit };
  return {
    strengthValue: [value, ...(parts as RegExpMatchArray[]).map((part) => (part[2] === base ? part[1] : `${part[1]}${part[2]}`))].join("/"),
    strengthUnit: base,
  };
}

/**
 * "Metformin + Glimepiride" with 1000mg/2mg -> "Metformin(1000mg) + Glimepiride(2mg)".
 * A volume such as "125mg/5ml" is one ingredient's concentration, so it stays together.
 */
export function compositionText(genericName: string, value: string, unit: string) {
  const strength = `${value}${unit}`;
  const names = genericName.split("+").map((name) => name.trim()).filter(Boolean);
  const strengths = strength.split("/");
  if (names.length > 1 && names.length === strengths.length && strengths.every((item) => /^\d+(?:\.\d+)?(?:mg|mcg|g|iu|%)$/.test(item))) {
    return names.map((name, index) => `${name}(${strengths[index]})`).join(" + ");
  }
  return `${genericName}(${strength})`;
}

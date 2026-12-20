import { describe, expect, test } from "bun:test";
import { syllableSpans, splitSyllables } from "../src/timing/syllables";

const pt = (word: string): string => splitSyllables(word, "pt").join("-");
const en = (word: string): string => splitSyllables(word, "en").join("-");

describe("splitSyllables in Portuguese", () => {
  // Portuguese is where the spelling rules earn their keep: nasal vowels stay
  // with their consonant, "lh"/"nh" never split, a doubled r or s breaks between
  // its two letters, and a falling diphthong is one syllable while a stressed
  // hiatus is two.
  test("splits a plain word at the consonant run", () => {
    expect(pt("cantar")).toBe("can-tar");
    expect(pt("saudade")).toBe("sau-da-de");
    expect(pt("trabalho")).toBe("tra-ba-lho");
    expect(pt("bailarina")).toBe("bai-la-ri-na");
  });

  test("keeps a nasal vowel whole", () => {
    expect(pt("coração")).toBe("co-ra-ção");
    expect(pt("não")).toBe("não");
    expect(pt("amanhecer")).toBe("a-ma-nhe-cer");
  });

  test("treats a falling diphthong as one syllable and a hiatus as two", () => {
    expect(pt("noite")).toBe("noi-te");
    expect(pt("caiu")).toBe("cai-u");
    expect(pt("saía")).toBe("sa-í-a");
    expect(pt("dia")).toBe("di-a");
  });

  test("keeps a digraph together", () => {
    expect(pt("gigante")).toBe("gi-gan-te");
    expect(pt("rainha")).toBe("rai-nha");
    expect(pt("trabalho")).toBe("tra-ba-lho");
  });

  test("breaks a doubled r or s between its two letters, as a singer does", () => {
    expect(pt("nossas")).toBe("nos-sas");
    expect(pt("guitarra")).toBe("gui-tar-ra");
    expect(pt("carro")).toBe("car-ro");
    expect(pt("gonna")).toBe("gon-na");
  });

  test("cuts at a written hyphen and drops it from the syllable", () => {
    expect(splitSyllables("guarda-chuva", "pt")).toEqual(["guar", "da", "chu", "va"]);
  });
});

describe("splitSyllables in English", () => {
  // Only the fallbacks: a consonant run splits between its last consonants, and
  // a single consonant goes with the next vowel. That gets "fam-i-ly" wrong as
  // "fa-mi-ly"; English is the fallback language and the report marks the rows
  // it is unsure about, so the rule stays small.
  test("splits six ordinary words", () => {
    expect(en("beautiful")).toBe("beau-ti-ful");
    expect(en("family")).toBe("fa-mi-ly");
    expect(en("important")).toBe("im-por-tant");
    expect(en("singing")).toBe("sin-ging");
    expect(en("hello")).toBe("hel-lo");
    expect(en("gonna")).toBe("gon-na");
  });

  test("leaves a one-syllable word alone", () => {
    expect(en("time")).toBe("time");
    expect(en("stop")).toBe("stop");
  });
});

describe("syllableSpans", () => {
  test("shares the word's span out by letter count when there are no character times", () => {
    const spans = syllableSpans("coração", 10, 11.2, "pt");
    expect(spans.map((span) => span.text)).toEqual(["co", "ra", "ção"]);
    expect(spans[0]!.start).toBe(10);
    // "co" and "ra" are two letters each of seven; "ção" takes the rest.
    expect(spans[1]!.start).toBeCloseTo(10 + (1.2 * 2) / 7, 5);
    expect(spans[2]!.end).toBe(11.2);
    // No gaps and no overlaps: each syllable ends where the next starts.
    expect(spans[0]!.end).toBe(spans[1]!.start);
    expect(spans[1]!.end).toBe(spans[2]!.start);
  });


  test("uses the character times when they line up with the letters", () => {
    const characters = [..."coração"].map((text, index) => ({
      text,
      start: 10 + index * 0.1,
      end: 10 + (index + 1) * 0.1,
    }));
    const spans = syllableSpans("coração", 10, 10.7, "pt", characters);
    // "ção" starts at the "ç", the fourth letter.
    expect(spans[2]!.start).toBeCloseTo(10.4, 5);
    expect(spans[1]!.start).toBeCloseTo(10.2, 5);
    // The last syllable still ends with the word.
    expect(spans[2]!.end).toBe(10.7);
  });

  test("ignores character times that do not fit the word", () => {
    const spans = syllableSpans("coração", 10, 11.2, "pt", [{ text: "c", start: 10, end: 10.1 }]);
    expect(spans[0]!.start).toBe(10);
    expect(spans[2]!.end).toBe(11.2);
  });
});

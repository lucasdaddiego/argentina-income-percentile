import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";
import artifactUrl from "../public/percentiles.v1.json?url";
import { fmtARS, fmtMonth, fmtPct, fmtUSD } from "../src/format";
import { ARTIFACT } from "./fixture";

const BLUE = { venta: 1450, fechaActualizacion: "2026-06-26" };
const bodyHtml = new DOMParser().parseFromString(indexHtml, "text/html").body.innerHTML;

interface BootOpts {
  artifact?: unknown;
  blue?: unknown | null;
  search?: string;
  presetIncome?: string; // set on the income field BEFORE init seeds state from the DOM
  presetPeople?: string; // set on the hh-size field BEFORE init
}

/** Mount the real index.html body, mock the two fetches, import main.ts (which auto-runs init), wait. */
async function boot(opts: BootOpts = {}) {
  const artifact = opts.artifact ?? ARTIFACT;
  const blue = opts.blue === undefined ? BLUE : opts.blue;
  document.body.innerHTML = bodyHtml;
  if (opts.presetIncome !== undefined) $i("income-number").value = opts.presetIncome;
  if (opts.presetPeople !== undefined) $i("hh-size").value = opts.presetPeople;
  window.history.replaceState(null, "", opts.search ?? "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("dolarapi")) {
        if (blue === null) return { ok: false, json: async () => ({}) };
        return { ok: true, json: async () => blue };
      }
      return { ok: true, json: async () => artifact };
    }),
  );
  vi.resetModules();
  const M = await import("../src/main");
  await vi.waitFor(() => {
    if (!document.getElementById("result")?.innerHTML) throw new Error("init not done");
  });
  await waitForBlue();
  return M;
}

/** The live blue lands after the first paint; wait until the USD toggle has settled either way. */
async function waitForBlue() {
  await vi.waitFor(() => {
    const b = document.querySelector('[data-cur="USD"]') as HTMLButtonElement | null;
    if (b && b.disabled && b.title.startsWith("Buscando")) throw new Error("blue pending");
  });
}

const REF_MONTH = ARTIFACT.cpi_monthly.reference_month;
const LAST_MONTH = ARTIFACT.cpi_monthly.months[ARTIFACT.cpi_monthly.months.length - 1].period;
/** Date the typed income: the survey's own month means no deflation applies. */
function setMonth(period: string) {
  const sel = $i("income-month");
  sel.value = period;
  sel.dispatchEvent(new Event("change"));
}

/** The artifact's CPI index of a month. */
const cpi = (period: string) => (ARTIFACT.cpi_monthly.months.find((m) => m.period === period) as { index: number }).index;
/** A buying-power tile by its label: [count, sub line]. */
function tileOf(label: string): [string, string] {
  const t = [...document.querySelectorAll("#buying-grid .bp-tile")].find((x) => x.querySelector(".bp-label")?.textContent === label);
  return [t?.querySelector(".bp-num")?.textContent ?? "", t?.querySelector(".bp-sub")?.textContent ?? ""];
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const $i = (id: string) => document.getElementById(id) as HTMLInputElement;
function setVal(id: string, v: string) {
  const el = $i(id);
  el.value = v;
  el.dispatchEvent(new Event("input"));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("init smoke", () => {
  it("boots against the artifact and renders the headline + source badge", async () => {
    await boot();
    expect($("result").innerHTML).toContain("percentil");
    expect($("source-badge").innerHTML).toContain("Encuesta Permanente de Hogares");
    expect($("site-footer").innerHTML).toContain("EPH");
  });

  it("explains the 2º/4º trimestre rule next to the pinned quarter", async () => {
    // The site skips the 1º and 3º trimestre (INDEC: they include the aguinaldo); the label
    // still comes from the pin.
    await boot();
    const body = $("methodology-body").innerHTML;
    expect(body).toContain("último <strong>2º o 4º trimestre</strong> publicado");
    expect(body).toContain(`(ahora, ${ARTIFACT.source.period_label})`);
    expect(body).not.toContain("Se usa el <strong>4º trimestre</strong>");
  });

  it("strips a stray query string on load", async () => {
    await boot({ search: "/?foo=bar" });
    expect(window.location.search).toBe("");
  });

  it("disables the USD toggle when the blue rate is unavailable", async () => {
    await boot({ blue: null });
    const usd = document.querySelector('[data-cur="USD"]') as HTMLButtonElement;
    expect(usd.disabled).toBe(true);
    // headline shows no USD equivalence line
    expect($("result").innerHTML).not.toContain("dólar blue");
  });

  it("converts the income as typed, not the deflated one, on the blue line", async () => {
    // One person, 1.450.000 pesos of the newest month at a blue of 1.450: US$1.000. The line used
    // to divide the survey-month pesos by today's blue and read ~US$751.
    await boot({ presetPeople: "1", presetIncome: "1450000" });
    expect(ARTIFACT.cpi_monthly.months.length).toBeGreaterThan(1); // the default month is deflated
    expect($("result").querySelector(".usd-eq")?.textContent).toBe(`≈ ${fmtUSD(1000)} al dólar blue`);
  });

  it("shows an error and bails when the artifact fails to load", async () => {
    // The Pages SPA fallback answers an unknown path with index.html: r.json() throws and the page
    // used to sit on "cargando datos…" forever.
    document.body.innerHTML = bodyHtml;
    window.history.replaceState(null, "", "/");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("dolarapi")) return { ok: true, json: async () => BLUE };
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );
    vi.resetModules();
    await import("../src/main");
    await vi.waitFor(() => {
      if (!$("source-badge").textContent?.includes("No se pudieron cargar")) throw new Error("not loaded");
    });
    expect($("result").innerHTML).toBe(""); // bailed before any render
  });

  it("loads the artifact from the bundler's asset URL, not the fixed public name", async () => {
    // The fixed /percentiles.v1.json name stays the same across data refreshes, so a cached copy goes
    // stale. The ?url import makes Vite emit a content-hashed copy under /assets/ and hand back its URL.
    await boot();
    const urls = vi.mocked(fetch).mock.calls.map(([u]) => String(u));
    expect(urls).toContain(artifactUrl);
    expect(urls).not.toContain("/percentiles.v1.json");
  });

  it("renders the whole page before the live blue arrives, even if it never does", async () => {
    document.body.innerHTML = bodyHtml;
    window.history.replaceState(null, "", "/");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("dolarapi")) return new Promise(() => {}); // connected, never answers
        return { ok: true, json: async () => ARTIFACT };
      }),
    );
    vi.resetModules();
    await import("../src/main");
    await vi.waitFor(() => {
      if (!$("result").innerHTML) throw new Error("init not done");
    });
    expect($("result").innerHTML).toContain("percentil");
    expect($("chart-cdf").innerHTML).toContain("svg");
    const usd = document.querySelector('[data-cur="USD"]') as HTMLButtonElement;
    expect(usd.disabled).toBe(true); // only the USD toggle waits
    expect(usd.title).toContain("Buscando");
    expect($("result").innerHTML).not.toContain("dólar blue");
  });

  it("tolerates a missing USD button when blue is unavailable", async () => {
    document.body.innerHTML = bodyHtml;
    document.querySelector('[data-cur="USD"]')?.remove();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("dolarapi")
          ? { ok: false, json: async () => ({}) }
          : { ok: true, json: async () => ARTIFACT },
      ),
    );
    vi.resetModules();
    await import("../src/main");
    await vi.waitFor(() => {
      if (!$("result").innerHTML) throw new Error("nope");
    });
    expect($("result").innerHTML).toContain("percentil");
  });
});

describe("currency toggle", () => {
  it("switches to USD and back, reformatting the income field", async () => {
    await boot();
    (document.querySelector('[data-cur="USD"]') as HTMLButtonElement).click();
    expect($("cur-prefix").textContent).toBe("US$");
    expect($i("income-number").value).not.toBe("");
    setVal("income-number", "1000"); // interpreted as USD -> *venta
    expect($("result").innerHTML).toContain("percentil");
    (document.querySelector('[data-cur="ARS"]') as HTMLButtonElement).click();
    expect($("cur-prefix").textContent).toBe("$");
  });

  it("ignores a USD click when the blue rate is unavailable", async () => {
    await boot({ blue: null });
    const usd = document.querySelector('[data-cur="USD"]') as HTMLButtonElement;
    usd.disabled = false; // a disabled button wouldn't fire onclick — re-enable to reach the guard
    usd.click();
    expect($("cur-prefix").textContent).toBe("$"); // guard returns early, still ARS
  });
});

describe("household controls", () => {
  it("reacts to a household-size change and clamps blanks to 1", async () => {
    await boot();
    setVal("hh-size", "5");
    expect($("result").innerHTML).toContain("percentil");
    setVal("hh-size", ""); // -> "1"
    expect($("result").innerHTML).toContain("percentil");
  });
});

// Income bands (people=1 and the income dated the survey month, so ipcf === income), covering
// every status/class/headline branch.
async function bootSolo(income: number, opts: BootOpts = {}) {
  const M = await boot(opts);
  setMonth(REF_MONTH);
  setVal("hh-size", "1");
  setVal("income-number", String(income));
  return M;
}

describe("income bands", () => {
  it("below p1 + indigence (pct<1)", async () => {
    await bootSolo(20000);
    expect($("result").innerHTML).toContain("percentil 1");
    expect($("poverty-line").innerHTML).toContain("indigencia");
    expect($("class-banner").innerHTML).toContain("Indigencia");
  });

  it("says 'menos de 1 de cada 100' below p1, never the p1 numbers", async () => {
    // $20.000 per person is under p1 ($30.000). The headline said "por debajo del percentil 1"
    // while the big number read "1º percentil" and "1 de cada 100" had less.
    await bootSolo(20000);
    const r = $("result").innerHTML;
    expect(r).toContain("por debajo del percentil 1");
    expect(r).toContain("Menos de 1 de cada 100");
    expect(r).not.toContain("º percentil");
    expect(r).not.toContain("<strong>1 de cada 100</strong>");
    const ex = $("headline-explain").innerHTML;
    expect(ex).toContain("menos de 1</strong> tiene menos que tu hogar");
    expect(ex).not.toContain("El <strong>percentil 1</strong> significa");
    expect($("sticky-bar").innerHTML).toContain("debajo del percentil 1");
  });

  it("poverty band (between CBA and CBT)", async () => {
    await bootSolo(300000);
    expect($("poverty-line").innerHTML).toContain("Bajo la línea de pobreza");
    expect($("poverty-line").innerHTML).toContain("salir de la pobreza");
  });

  it("vulnerable band lands in decile 5 (milestone target dedup)", async () => {
    await bootSolo(420000);
    expect($("milestones").innerHTML).toContain("para");
    expect($("class-banner").innerHTML).toContain("vulnerable");
  });

  it("middle class above the median", async () => {
    await bootSolo(600000);
    expect($("poverty-line").innerHTML).toContain("Sobre la línea de pobreza");
    expect($("poverty-line").innerHTML).toContain("colchón");
  });

  it("top of decile 10 but below the 1% (cima shown)", async () => {
    await bootSolo(1300000);
    expect($("cima-section").hidden).toBe(false);
    expect($("cima-explain").innerHTML).toContain("decil 10");
    expect($("chart-tail").innerHTML).toContain("svg");
  });

  it("inside the 1% — all milestones passed, top class", async () => {
    await bootSolo(4000000);
    expect($("result").innerHTML).toContain("1%");
    expect($("milestones").innerHTML).toContain("superó todos");
    expect($("context-strip").innerHTML).toContain("En la cima");
    expect($("cima-explain").innerHTML).toContain("1% más alto");
  });

  it("captions the steepness chart when every milestone is passed on the first render", async () => {
    // straight into the top 1% (no earlier render to leave a caption behind): renderMilestones
    // returns early, but renderVisuals still draws #chart-steepness, so it needs its caption.
    // The preset is dated the newest CPI month (the default), so type 4.000.000 survey pesos in
    // that month's pesos: the amount stays top 1% whatever vintage the CPI sync has published.
    const c = ARTIFACT.cpi_monthly;
    const factor = c.months[0].index / c.months[c.months.length - 1].index;
    await boot({ presetIncome: String(Math.ceil(4000000 / factor)), presetPeople: "1" });
    expect($("milestones").innerHTML).toContain("superó todos");
    expect($("chart-steepness").innerHTML).toContain("svg");
    expect($("foot-steepness").textContent).toContain("percentil");
  });

  it("places the income against the median AND the mean, not the median alone", async () => {
    // Default household: $1.500.000 / 3 = $500.000 per person, above the median ($450.000) but
    // below the mean ($635.996). The copy used to say "por encima de los dos" here.
    await boot();
    setMonth(REF_MONTH);
    expect($("headline-explain").innerHTML).toContain("entre la mediana y el promedio");
    expect($("headline-explain").innerHTML).not.toContain("los dos");
    setVal("hh-size", "1");
    setVal("income-number", "1300000");
    expect($("headline-explain").innerHTML).toContain("por encima de los dos");
    setVal("income-number", "300000");
    expect($("headline-explain").innerHTML).toContain("por debajo de los dos");
  });

  it("counts the survey sample in persons, the unit n_unweighted is in", async () => {
    // measures.ipcf.n_unweighted counts rows of the individual base (31.690 persons in 11.628
    // households for 4T-2025); the copy used to call them "hogares".
    await boot();
    const n = ARTIFACT.measures.ipcf.n_unweighted.toLocaleString("es-AR");
    expect($("headline-explain").innerHTML).toContain(`${n} personas, no un padrón`);
    expect($("headline-explain").innerHTML).not.toContain("hogares, no un padrón");
  });

  it("cima copy when below the top 10%", async () => {
    await bootSolo(200000);
    expect($("cima-section").hidden).toBe(true);
  });
});

describe("mes de tu ingreso (deflation to the survey month)", () => {
  it("defaults to the newest CPI month and brings the typed income back to survey pesos", async () => {
    await boot();
    expect($i("income-month").value).toBe(LAST_MONTH);
    setVal("hh-size", "1");
    setVal("income-number", "600000");
    const c = ARTIFACT.cpi_monthly;
    const factor = c.months[0].index / c.months[c.months.length - 1].index;
    const v = 600000 * factor; // survey-month pesos for $600.000 of the newest CPI month
    expect(factor).toBeLessThan(0.9);
    expect($("per-person-val").textContent).toBe("$600.000"); // the arithmetic the user typed
    expect($("per-person").innerHTML).toContain(`son <strong>${fmtARS(v)}</strong> por persona en pesos de ${c.reference_label}`);
    expect($("per-person").innerHTML).toContain(`descontada la inflación entre ambos (${fmtPct((1 / factor - 1) * 100)})`);
    expect($("sticky-bar").innerHTML).toContain(`<strong>${fmtARS(v)}</strong> por persona (pesos de ${c.reference_label})`);
    expect($("poverty-line").innerHTML).toContain(`<strong>${fmtARS(v)}</strong>`); // the lookups use the deflated value
    const deflated = Number($("result").innerHTML.match(/percentil (\d+)/)![1]);
    // The same pesos dated the survey month rank higher: nothing to deflate.
    setMonth(REF_MONTH);
    expect($("per-person").innerHTML).toContain("se compara tal cual");
    expect($("sticky-bar").innerHTML).not.toContain("pesos de");
    expect($("poverty-line").innerHTML).toContain("<strong>$600.000</strong>");
    const nominal = Number($("result").innerHTML.match(/percentil (\d+)/)![1]);
    expect(nominal).toBeGreaterThan(deflated);
  });

  it("lists every CPI month, in order, with its Spanish label", async () => {
    await boot();
    const opts = [...$i("income-month").querySelectorAll("option")];
    expect(opts.map((o) => o.value)).toEqual(ARTIFACT.cpi_monthly.months.map((m) => m.period));
    expect(opts[0].textContent).toBe(fmtMonth(REF_MONTH));
    expect(opts[opts.length - 1].textContent).toBe(fmtMonth(LAST_MONTH));
  });

  it("deflates the cohort income the same way and says so", async () => {
    await boot();
    const c = ARTIFACT.cpi_monthly;
    const factor = c.months[0].index / c.months[c.months.length - 1].index;
    $i("cohort-group").value = "all";
    setVal("cohort-income", "900000");
    expect($("cohort-result").innerHTML).toContain(`<strong>$900.000</strong> (≈ ${fmtARS(900000 * factor)} de ${c.reference_label})`);
    setMonth(REF_MONTH); // re-ranks the cohort too
    expect($("cohort-result").innerHTML).toContain("<strong>$900.000</strong>) está");
    expect($("cohort-result").innerHTML).not.toContain("≈");
  });

  it("compares the canasta tile in survey pesos and the time machine in equivalent pesos", async () => {
    await boot();
    expect($("buying-grid").innerHTML).toContain(`, ${ARTIFACT.poverty_lines.period_label}`);
    expect($("time-result").innerHTML).toContain(`pesos de ${ARTIFACT.cpi_monthly.reference_label}`);
    expect($("methodology-body").innerHTML).toContain(`IPC disponible hasta ${fmtMonth(LAST_MONTH)}`);
  });
});

describe("accessibility", () => {
  it("exposes the toggles as groups with aria-pressed, and the sticky edit control as a button", async () => {
    await boot();
    expect($("currency-toggle").getAttribute("role")).toBe("group");
    expect($("geo-toggle").getAttribute("role")).toBe("group");
    const ars = document.querySelector('[data-cur="ARS"]') as HTMLButtonElement;
    const usd = document.querySelector('[data-cur="USD"]') as HTMLButtonElement;
    expect(ars.getAttribute("aria-pressed")).toBe("true");
    expect(usd.getAttribute("aria-pressed")).toBe("false");
    usd.click();
    expect(usd.getAttribute("aria-pressed")).toBe("true");
    expect(ars.getAttribute("aria-pressed")).toBe("false");
    const aglo = document.querySelector('[data-geo="aglo"]') as HTMLButtonElement;
    const region = document.querySelector('[data-geo="region"]') as HTMLButtonElement;
    aglo.click();
    expect(aglo.getAttribute("aria-pressed")).toBe("true");
    expect(region.getAttribute("aria-pressed")).toBe("false");
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    ($("sticky-bar").querySelector("button.sticky-edit") as HTMLButtonElement).click(); // keyboard-reachable
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe("one-person household", () => {
  it("marks the individual ruler and prefills the cohort income", async () => {
    // preset BEFORE init so renderSplits sees a 1-person household and prefills the cohort field
    await boot({ presetPeople: "1", presetIncome: "800000" });
    expect($("dual-explain").innerHTML).toContain("1 persona");
    expect($i("cohort-income").value).not.toBe("");
  });
});

describe("cohort comparator", () => {
  it("prompts, then ranks against all earners and within a group", async () => {
    const M = await boot();
    const sel = $i("cohort-group");
    setVal("cohort-income", ""); // empty -> prompt
    expect($("cohort-result").innerHTML).toContain("Ingresá");
    sel.value = "all";
    setVal("cohort-income", "900000");
    expect($("cohort-result").innerHTML).toContain("entre todos los que cobran");
    // pick a real group (first optgroup option)
    const opt = sel.querySelector("optgroup option") as HTMLOptionElement;
    sel.value = opt.value;
    sel.dispatchEvent(new Event("change"));
    expect($("cohort-result").innerHTML).toContain("percentil");
    void M;
  });

  it("returns early for an unknown group key, leaving the prior result", async () => {
    await boot();
    const sel = $i("cohort-group");
    // first produce a real result…
    sel.value = "all";
    setVal("cohort-income", "500000");
    expect($("cohort-result").innerHTML).toContain("percentil");
    // …then switch to an invalid group: updateCohort returns early, result is left untouched
    const o = document.createElement("option");
    o.value = "sexo:zzz";
    sel.appendChild(o);
    sel.value = "sexo:zzz";
    sel.dispatchEvent(new Event("change"));
    expect($("cohort-result").innerHTML).toContain("percentil");
  });
});

describe("geography toggle", () => {
  it("switches between aglomerados and regions", async () => {
    await boot();
    (document.querySelector('[data-geo="aglo"]') as HTMLButtonElement).click();
    expect($("geo-caption").textContent).toContain("aglomerado");
    (document.querySelector('[data-geo="region"]') as HTMLButtonElement).click();
    expect($("geo-caption").textContent).toContain("región");
  });

  it("spaces the aglomerado footnote around the city count", async () => {
    await boot();
    (document.querySelector('[data-geo="aglo"]') as HTMLButtonElement).click();
    expect($("foot-regions").textContent).toMatch(/sobre la mediana de \d+ de \d+ ciudades/);
  });
});

describe("cost & budget", () => {
  it("edits a cost line, changes region and resets", async () => {
    await boot();
    const inp = document.querySelector(".cost-input") as HTMLInputElement;
    inp.value = "999999";
    inp.dispatchEvent(new Event("input"));
    expect($("cost-grand-total").textContent).not.toBe("—");
    const region = $i("cost-region");
    region.value = "CABA";
    region.dispatchEvent(new Event("change"));
    (document.getElementById("cost-reset") as HTMLButtonElement).click();
    expect($("cost-region").innerHTML).toContain("Buenos Aires");
  });

  it("dates the household poverty line it quotes next to today's prices", async () => {
    // The basket is priced mid-2026; the CBT is the survey month's. Undated, the two read as one month.
    await boot();
    const cbt3 = fmtARS(ARTIFACT.poverty_lines.cbt_adulto_equiv * 3);
    expect($("cost-analysis").innerHTML).toContain(`era ~${cbt3} en ${ARTIFACT.poverty_lines.period_label}.`);
  });

  it("says the minimum wage and pension fall short only when they do, against the edited basket", async () => {
    await boot();
    // Default basket ($1.475.423) is above both the SMVM ($367.800) and the jubilación ($403.318).
    expect($("cost-analysis").innerHTML).toContain("Para ubicarlo entre dos extremos");
    expect($("cost-analysis").innerHTML).toContain(
      "El <strong>salario mínimo</strong> ($367.800, junio 2026) y la <strong>jubilación mínima</strong> ($403.318, junio 2026) no alcanzan ni para estos gastos fijos.",
    );
    const setCosts = (amounts: Record<string, string>) => {
      document.querySelectorAll<HTMLInputElement>(".cost-input").forEach((inp) => {
        inp.value = amounts[inp.dataset.key as string] ?? "0";
        inp.dispatchEvent(new Event("input"));
      });
    };
    setCosts({ alquiler: "300000" }); // below both
    expect($("cost-analysis").innerHTML).not.toContain("salario mínimo</strong> (");
    expect($("cost-analysis").innerHTML).not.toContain("no alcanza");
    expect($("cost-analysis").innerHTML).toContain("Como referencia");
    setCosts({ alquiler: "380000" }); // above the SMVM, below the jubilación
    expect($("cost-analysis").innerHTML).toContain("El <strong>salario mínimo</strong> ($367.800, junio 2026) no alcanza ni para");
    expect($("cost-analysis").innerHTML).not.toContain("jubilación mínima");
    setCosts({ alquiler: "390000", expensas: "5000" }); // $395.000: still below the jubilación in May pesos
    expect($("cost-analysis").innerHTML).not.toContain("jubilación mínima");
    setCosts({ alquiler: "300000", expensas: "100000", luz: "10000" }); // $410.000: above both
    expect($("cost-analysis").innerHTML).toContain("no alcanzan ni para");
  });

  it("brings the minimum wage and pension to the basket's month before it compares them", async () => {
    // Both are June 2026 pesos, the basket is May 2026: $403.318 of June are ~$395.849 of May. A
    // $400.000 basket is above that pension; compared as published it read as below.
    await boot();
    const c = ARTIFACT.cost_of_living;
    const jubInBasketPesos = c.reference_incomes.jubilacion_minima * (cpi(c.price_month) / cpi(c.reference_incomes.price_month));
    expect(jubInBasketPesos).toBeLessThan(400000);
    expect(c.reference_incomes.jubilacion_minima).toBeGreaterThan(400000);
    document.querySelectorAll<HTMLInputElement>(".cost-input").forEach((inp) => {
      inp.value = inp.dataset.key === "alquiler" ? "400000" : "0";
      inp.dispatchEvent(new Event("input"));
    });
    expect($("cost-analysis").innerHTML).toContain("jubilación mínima</strong> ($403.318, junio 2026)");
  });

  it("compares the basket with the income in pesos of the basket's month", async () => {
    // $2.000.000 of October 2026 against a May 2026 basket: the comparison uses ~$1.815.651. The
    // old code compared the $2.000.000 as typed, about 10 % too much.
    await boot({ presetIncome: "2000000" });
    const c = ARTIFACT.cost_of_living;
    expect(c.price_month).toBe("2026-05");
    expect(LAST_MONTH).not.toBe(c.price_month);
    const inMay = 2000000 * (cpi(c.price_month) / cpi(LAST_MONTH));
    const total = c.lines.reduce((s, l) => s + l.amount, 0);
    const a = $("cost-analysis").innerHTML;
    expect(a).toContain(`a precios de mayo 2026.`);
    expect(a).toContain(`($2.000.000 de ${fmtMonth(LAST_MONTH)}, que son <strong>${fmtARS(inMay)}</strong> en pesos de mayo 2026)`);
    expect(a).toContain(`te quedarían <strong>${fmtARS(inMay - total)}</strong> (pesos de mayo 2026) por mes`);
    expect(a).not.toContain(fmtARS(2000000 - total));
    expect($("chart-budget").innerHTML).toContain("Tu ingreso del hogar, en pesos de mayo 2026 — ");
    expect($("cost-caveats").innerHTML).toContain("en pesos de mayo 2026");
    // A deficit is in the same pesos.
    setVal("income-number", "1000000");
    const inMayLow = 1000000 * (cpi(c.price_month) / cpi(LAST_MONTH));
    expect($("cost-analysis").innerHTML).toContain(`faltarían <strong>${fmtARS(total - inMayLow)}</strong> (pesos de mayo 2026) por mes`);
    // An income of the basket's own month is compared as typed, with no conversion text.
    setMonth(c.price_month);
    setVal("income-number", "2000000");
    const same = $("cost-analysis").innerHTML;
    expect(same).toContain(`Tu ingreso del hogar (<strong>$2.000.000</strong>) cubre`);
    expect(same).toContain(`te quedarían <strong>${fmtARS(2000000 - total)}</strong> por mes`);
    expect(same).not.toContain("que son");
    expect($("chart-budget").innerHTML).toContain("Tu ingreso del hogar — ");
  });

  it("counts goods, rents and minimum wages with the income in pesos of each value's month", async () => {
    // Default month (October 2026) against May 2026 prices: $2.100.000 buys 908 litres at $2.100,
    // not the 1.000 that the income as typed gave.
    await boot({ presetIncome: "2100000" });
    const c = ARTIFACT.cost_of_living;
    const nafta = c.goods.find((g) => g.key === "nafta") as (typeof c.goods)[number];
    expect([nafta.price, nafta.price_month, LAST_MONTH]).toEqual([2100, "2026-05", "2026-10"]);
    const n = (v: number) => (v >= 10 ? Math.round(v).toLocaleString("es-AR") : v.toLocaleString("es-AR", { maximumFractionDigits: 1 }));
    const at = (month: string) => 2100000 * (cpi(month) / cpi(LAST_MONTH));
    expect(tileOf("litros de nafta súper")).toEqual(["908", "$2.100/L, mayo 2026"]);
    for (const g of c.goods) expect(tileOf(g.label)[0]).toBe(n(at(g.price_month) / g.price));
    expect(tileOf("alquileres (GBA)")).toEqual([n(at(c.price_month) / c.rent_by_region.GBA), "alquiler $668k, mayo 2026"]);
    expect(tileOf("salarios mínimos")).toEqual([n(at(c.reference_incomes.price_month) / c.reference_incomes.smvm), "SMVM $368k, junio 2026"]);
    expect($("buying-foot").innerHTML).toContain(`Tu ingreso de ${fmtMonth(LAST_MONTH)} se lleva con el IPC a pesos del mes de cada precio`);
    expect($("buying-foot").innerHTML).not.toContain("Precios de referencia, mediados de 2026");
    // The blue tile still divides the income as typed by today's rate.
    expect(tileOf("dólares al blue")[0]).toBe(n(2100000 / BLUE.venta));
    // An income of the price's own month divides as typed.
    setMonth(nafta.price_month);
    expect(tileOf("litros de nafta súper")[0]).toBe("1.000");
  });

  it("counts rents with the rent the user typed, not the region default", async () => {
    await boot();
    const rent = document.querySelector<HTMLInputElement>('.cost-input[data-key="alquiler"]') as HTMLInputElement;
    rent.value = "1.000.000";
    rent.dispatchEvent(new Event("input"));
    expect($("buying-grid").innerHTML).toContain("alquiler $1M");
    expect($("buying-grid").innerHTML).toContain("alquileres como el tuyo");
    // A region change resets the rent to that region's default, and the label says so again.
    const region = $i("cost-region");
    region.value = "CABA";
    region.dispatchEvent(new Event("change"));
    expect($("buying-grid").innerHTML).toContain("alquileres (CABA)");
  });

  it("shows a deficit when costs exceed a low income", async () => {
    await bootSolo(150000);
    expect($("cost-analysis").innerHTML).toContain("faltarían");
  });

  it("shows a surplus when income covers the basket", async () => {
    await bootSolo(8000000);
    expect($("cost-analysis").innerHTML).toContain("quedarían");
  });
});

describe("time machine", () => {
  it("changes quarter and inflation", async () => {
    await boot();
    const q = $i("time-quarter");
    q.value = q.options[0].value;
    q.dispatchEvent(new Event("change"));
    setVal("time-infl", "12");
    expect($("time-infl-out").textContent).toBe("12%");
    expect($("time-result").innerHTML).toContain("mediana");
  });

  it("names the CPI base quarter as the unit, not 'pesos de hoy'", async () => {
    // The CPI series ends at its base quarter, so realMed is in pesos of that quarter while the
    // income field holds whatever the user earns now.
    await boot();
    const t = $("time-result").innerHTML;
    expect(t).not.toContain("pesos de hoy");
    expect(t).toContain(`pesos del ${ARTIFACT.history.cpi_base_label}`);
  });

  it("handles an empty inflation value", async () => {
    await boot();
    const infl = $i("time-infl");
    Object.defineProperty(infl, "value", { value: "", configurable: true });
    infl.dispatchEvent(new Event("input"));
    expect($("time-result").innerHTML).toContain("mediana");
  });
});

describe("window events", () => {
  it("hides/shows the sticky bar on scroll and scrolls up on click", async () => {
    await boot();
    const headline = $("headline");
    headline.getBoundingClientRect = () => ({ bottom: 100 }) as DOMRect;
    window.dispatchEvent(new Event("scroll"));
    expect($("sticky-bar").hidden).toBe(true);
    headline.getBoundingClientRect = () => ({ bottom: 0 }) as DOMRect;
    window.dispatchEvent(new Event("scroll"));
    expect($("sticky-bar").hidden).toBe(false);
    $("sticky-bar").click(); // scrollIntoView (polyfilled) — must not throw
  });

  it("re-renders visuals on resize (debounced)", async () => {
    await boot();
    window.dispatchEvent(new Event("resize"));
    await new Promise((r) => setTimeout(r, 200));
    expect($("chart-cdf").innerHTML).toContain("svg");
  });

  it("re-renders on a dark-mode change", async () => {
    let handler: (() => void) | undefined;
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: (_: string, cb: () => void) => {
        handler = cb;
      },
    }));
    await boot();
    expect(handler).toBeTypeOf("function");
    handler?.();
    expect($("result").innerHTML).toContain("percentil");
  });
});

describe("artifact variants", () => {
  function craft(mut: (a: ReturnType<typeof structuredClone<typeof ARTIFACT>>) => void) {
    const a = structuredClone(ARTIFACT);
    mut(a);
    return a;
  }

  it("hides cost & buying sections when cost_of_living is absent", async () => {
    const a = craft((a) => {
      delete (a as { cost_of_living?: unknown }).cost_of_living;
    });
    const M = await boot({ artifact: a });
    expect($("cost-section").hidden).toBe(true);
    expect($("buying-section").hidden).toBe(true);
    // the cost controls stay wired — exercise the helpers' no-cost guards
    $i("cost-region").dispatchEvent(new Event("change")); // rentDefault(!c) -> 0
    (document.getElementById("cost-reset") as HTMLButtonElement).click(); // initCostValues(!c) -> return
    expect(M.effectiveCostLines()).toEqual([]); // effectiveCostLines(!c) -> []
    expect(M.recomputeBudget()).toBeUndefined(); // recomputeBudget(!c) -> early return
  });

  it("totals a persona-scoped, zero-amount basket (else-scope + zero-total branches)", async () => {
    const a = craft((a) => {
      a.cost_of_living.lines = a.cost_of_living.lines.map((l, i) => ({
        ...l,
        amount: 0,
        scope: i === 0 ? "persona" : l.scope, // one per-person line so the *N branch runs
      }));
      a.cost_of_living.rent_by_region = {} as never;
    });
    await boot({ artifact: a });
    expect($("cost-grand-total").textContent).toBe("$0"); // total === 0 -> ratio branch
  });

  it("omits the buying goods when none are present", async () => {
    const a = craft((a) => {
      delete (a.cost_of_living as { goods?: unknown }).goods;
    });
    await boot({ artifact: a });
    expect($("buying-grid").innerHTML).toContain("canastas");
  });

  it("renders the plural margin copy when sampling error exceeds a point", async () => {
    const a = craft((a) => {
      a.measures.ipcf.n_unweighted = 4; // tiny n -> wide margin -> "puntos"
    });
    await boot({ artifact: a });
    expect($("headline-explain").innerHTML).toContain("puntos");
  });

  it("tolerates trend periods missing from the CPI/SMVM series", async () => {
    const a = craft((a) => {
      const first = a.history.median_ipcf_quarterly[0].period;
      a.history.cpi_quarterly = a.history.cpi_quarterly.filter((c) => c.period !== first);
      a.history.smvm_quarterly = [{ period: "9999-T9", smvm: 1 }];
    });
    await boot({ artifact: a });
    expect($("foot-trend-smvm").innerHTML).toContain("salario mínimo");
  });

  it("keeps the real-terms median change invariant to the CPI base", async () => {
    await boot();
    const base = $("foot-trend-median").innerHTML;
    // Re-express the CPI series on another base (last quarter = 200 instead of 100). A change in
    // real terms must not move, so BOTH endpoints have to be deflated, not only the first one.
    const a = craft((a) => {
      a.history.cpi_quarterly = a.history.cpi_quarterly.map((c) => ({ ...c, index: c.index * 2 }));
    });
    await boot({ artifact: a });
    expect($("foot-trend-median").innerHTML).toBe(base);
  });

  it("skips the SMVM footnote when the series is empty", async () => {
    const a = craft((a) => {
      a.history.smvm_quarterly = [];
    });
    await boot({ artifact: a });
    expect($("foot-trend-median").innerHTML).toContain("mediana");
  });
  it("compares the SMVM with the income in pesos of the SMVM's month", async () => {
    // One person earning exactly one SMVM. Dated the SMVM's own month (June 2026) the cell must
    // read 1×. Dated October 2026 the same pesos buy less: 0,92×, not the 1× that the income as
    // typed gave, and not the ≈0,75× of the income in survey-month pesos.
    const ri = ARTIFACT.cost_of_living.reference_incomes;
    await boot({ presetIncome: String(ri.smvm), presetPeople: "1" });
    expect([ri.price_month, LAST_MONTH]).toEqual(["2026-06", "2026-10"]);
    const cell = () =>
      [...document.querySelectorAll("#context-strip .ctx-cell")].find((c) => c.textContent?.includes("Vs. salario mínimo"));
    expect(cell()?.querySelector(".ctx-value")?.textContent).toBe("0,92×");
    expect(cell()?.querySelector(".ctx-sub")?.textContent).toBe("por persona, vs SMVM $368k de junio 2026");
    setMonth(ri.price_month);
    expect(cell()?.querySelector(".ctx-value")?.textContent).toBe("1×");
  });

  it("omits the SMVM cells when no reference income is present", async () => {
    const a = craft((a) => {
      a.cost_of_living.reference_incomes = {} as never;
    });
    await boot({ artifact: a });
    expect($("context-strip").innerHTML).not.toContain("salario mínimo");
  });

  it("escapes artifact strings that land in title attributes", async () => {
    const a = craft((a) => {
      a.cost_of_living.lines[0].detail = 'Depto "estándar" <2 amb> & más';
      a.cost_of_living.lines[0].source = 'Fuente "X"';
    });
    await boot({ artifact: a });
    const tr = document.querySelector("table.cost-table tbody tr") as HTMLTableRowElement;
    expect(tr.title).toBe('Depto "estándar" <2 amb> & más  ·  Fuente: Fuente "X"'); // the whole string, not up to the first quote
    expect(tr.querySelectorAll("td")).toHaveLength(2); // and the row is intact
  });

  it("renders a methodology mismatch mark when our figures diverge from INDEC", async () => {
    const a = craft((a) => {
      a.indec_reference_ipcf.gini = 0.9;
      a.indec_reference_ipcf.median = 1;
    });
    await boot({ artifact: a });
    expect($("methodology-body").innerHTML).toContain("✗");
  });

  it("falls back when a middle decile has no upper bound", async () => {
    const a = craft((a) => {
      a.measures.ipcf.deciles[5].hasta = null; // decile 6's upper bound
    });
    // income in decile 6 exercises the "gap chip" (ds[decile-1].hasta ?? v) + "sin tope" upper bound
    await bootSolo(500000, { artifact: a });
    expect($("ladder-explain").innerHTML).toContain("decil");
    // income in decile 7 exercises the lower-bound fallback (ds[decile-2].hasta ?? 0)
    await bootSolo(600000, { artifact: a });
    expect($("ladder-explain").innerHTML).toContain("decil");
  });

  it("handles a buying region with no rent and no live blue", async () => {
    const a = craft((a) => {
      a.cost_of_living.rent_by_region = {} as never;
      a.cost_of_living.lines = a.cost_of_living.lines.filter((l) => l.key !== "alquiler");
    });
    await boot({ artifact: a, blue: null });
    expect($("buying-grid").innerHTML).toContain("canastas");
  });
});

describe("misc branch coverage", () => {
  it("falls back to default state when the control fields are blank", async () => {
    await boot({ presetIncome: "", presetPeople: "" });
    expect($("result").innerHTML).toContain("percentil");
  });

  it("handles a cleared (zero) income", async () => {
    await boot();
    setVal("hh-size", "1");
    setVal("income-number", "0");
    expect($("vistazo-synthesis").innerHTML).toContain("resumen");
  });

  it("recomputeBudget tolerates a missing grand-total cell", async () => {
    const M = await boot();
    document.getElementById("cost-grand-total")?.remove();
    expect(M.recomputeBudget()).toBeUndefined(); // if(gt) false branch — no throw
  });

  it("returns early from updateTime for a quarter outside the CPI series", async () => {
    await boot();
    const q = $i("time-quarter");
    const before = $("time-result").innerHTML;
    const o = document.createElement("option");
    o.value = "9999-T9";
    q.appendChild(o);
    q.value = "9999-T9";
    q.dispatchEvent(new Event("change"));
    expect($("time-result").innerHTML).toBe(before); // unchanged: updateTime bailed
  });
});

describe("exported pure helpers", () => {
  it("classIndexOf falls back for gapped class lists", async () => {
    const M = await boot();
    const gapped = [
      { lo: 0, hi: 10 },
      { lo: 20, hi: 30 },
    ] as Parameters<typeof M.classIndexOf>[0];
    expect(M.classIndexOf(gapped, 15)).toBe(1); // not found, v>0 -> last
    expect(M.classIndexOf(gapped, -5)).toBe(0); // not found, v<=0 -> first
    expect(M.classIndexOf(gapped, 5)).toBe(0); // found
  });

  it("fmtPeople adapts units across magnitudes", async () => {
    const M = await boot();
    expect(M.fmtPeople(2_500_000)).toContain("M");
    expect(M.fmtPeople(4500)).toContain("mil");
    expect(M.fmtPeople(500)).toBe("menos de mil");
  });

  it("reformatWithCaret tolerates a null caret position", async () => {
    const M = await boot();
    const inp = document.createElement("input");
    inp.value = "1234567";
    Object.defineProperty(inp, "selectionStart", { value: null, configurable: true });
    M.reformatWithCaret(inp);
    expect(inp.value).toBe("1.234.567");
  });
});

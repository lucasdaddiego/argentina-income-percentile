"""Structural invariants of the pinned reference data. Importing config.py is what covers it;
these assertions document the contract the rest of the pipeline relies on."""

from __future__ import annotations

from itertools import pairwise

from pipeline import config


def test_measures_have_documented_keys():
    expected = {"key", "value_col", "weight_col", "decile_col", "include_zero", "label", "short", "universe"}
    assert set(config.MEASURES) == {"individual", "ipcf"}
    for key, spec in config.MEASURES.items():
        assert set(spec) == expected
        assert spec["key"] == key
        assert isinstance(spec["include_zero"], bool)
    # The hero/poverty base never uses the uncorrected PONDERA weight.
    assert config.MEASURES["ipcf"]["weight_col"] == "PONDIH"
    assert config.MEASURES["individual"]["weight_col"] == "PONDII"
    assert config.HERO_MEASURE in config.MEASURES


def test_region_and_aglomerado_maps_are_int_to_str():
    for m in (config.REGION_NAMES, config.AGLOMERADO_NAMES):
        assert m
        assert all(isinstance(k, int) and isinstance(v, str) and v for k, v in m.items())


def test_poverty_lines_positive():
    assert config.POVERTY_LINES["cba_adulto_equiv"] > 0
    assert config.POVERTY_LINES["cbt_adulto_equiv"] > config.POVERTY_LINES["cba_adulto_equiv"]


def test_indec_reference_covers_deciles_1_to_10():
    deciles = config.INDEC_IPCF_Q4_2025["deciles"]
    assert [d["decile"] for d in deciles] == list(range(1, 11))
    # Only the open-ended top decile has no upper limit.
    assert deciles[-1]["hasta"] is None
    assert all(d["hasta"] is not None for d in deciles[:-1])
    assert config.INDEC_IPCF_Q4_2025["gini"] > 0


def test_splits_reference_codes_are_ints():
    for spec in config.SPLITS.values():
        assert spec["col"]
        assert all(isinstance(code, int) and isinstance(label, str) for code, label in spec["groups"].items())
    assert config.SPLIT_MIN_N > 0
    assert config.ZIP_NAME in config.ZIP_URL
    assert len(config.ARTIFACT_PATHS) == 2


def test_cpi_monthly_is_contiguous_from_the_survey_reference_month():
    c = config.CPI_MONTHLY
    assert c["reference_month"] == config.POVERTY_LINES["period"]
    months = [m["period"] for m in c["months"]]
    assert months[0] == c["reference_month"]
    # consecutive months, no gap: the web app deflates by the ratio between two of them
    for a, b in pairwise(months):
        y, mo = int(a[:4]), int(a[5:7])
        nxt = f"{y + 1}-01" if mo == 12 else f"{y}-{mo + 1:02d}"
        assert b == nxt, (a, b)
    idx = [m["index"] for m in c["months"]]
    assert all(x > 0 for x in idx) and idx == sorted(idx)  # Argentine CPI never fell month on month here
    assert "peso" in c["source"] and "INDEC" in c["source"]


def test_every_indigence_figure_names_its_month():
    # Two CBA figures reach the page: the survey-month line (poverty section) and the newer
    # "piso de indigencia" in the cost basket. An undated second figure read as a contradiction.
    floor = config.COST_OF_LIVING["floor"]
    amount = f"${floor['amount']:,.0f}".replace(",", ".")
    texts = [line["detail"] for line in config.COST_OF_LIVING["lines"] if amount in line["detail"]]
    assert texts, "the cost basket no longer quotes the floor: drop this test"
    assert all("mayo 2026" in t and config.POVERTY_LINES["period_label"] in t for t in texts)
    assert "may-2026" in floor["detail"]


def test_every_cost_value_names_a_price_month_the_cpi_series_covers():
    # The web app brings the typed income to each value's month with the monthly CPI. A month
    # outside the series (a newer survey pin drops the older months) would divide by nothing.
    months = {m["period"] for m in config.CPI_MONTHLY["months"]}
    c = config.COST_OF_LIVING
    priced = [c["price_month"], c["reference_incomes"]["price_month"], *(g["price_month"] for g in c["goods"])]
    assert len(priced) == 2 + len(c["goods"])
    assert all(p in months for p in priced), priced
    # The months the dated sources name.
    assert c["reference_incomes"]["price_month"] == "2026-06" and "jun-2026" in c["reference_incomes"]["notes"]
    assert all(g["price_month"] == "2026-05" for g in c["goods"] if "may-2026" in g["source"])

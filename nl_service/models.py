"""Structured outputs the models must return (enforced by the API via output_format)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class RouterOut(BaseModel):
    intent: Literal["data", "help", "out_of_scope"]
    standalone_question: str = Field(description="the question rewritten to stand alone, resolving follow-ups")
    uses_previous_turn: bool = Field(description="true if it modifies or refers to the previous question")
    reply: str | None = Field(description="short answer for help/out_of_scope only, else null")


class Chart(BaseModel):
    type: Literal["line", "bar", "stacked_bar", "heatmap", "kpi", "table"]
    x: str | None = Field(description="result column for the x axis")
    y: list[str] = Field(description="result columns to plot as values")
    series: str | None = Field(description="result column that splits lines/bars, e.g. plant_name")
    title: str


class BillSavingsRequest(BaseModel):
    plants: list[str] | None = Field(description="plant names exactly as listed, or null for every plant in scope")
    from_month: str = Field(description="first month as the user named it (the Savings page month), YYYY-MM")
    to_month: str = Field(description="last month as the user named it (the Savings page month), YYYY-MM")


class SqlPlan(BaseModel):
    sql: str | None = Field(description="one PostgreSQL SELECT, or null if it cannot be answered")
    clarification: str | None = Field(description="question back to the user when sql is null, else null")
    chart: Chart
    assumptions: list[str] = Field(description="short, user-facing, only non-obvious ones")
    bill_savings: BillSavingsRequest | None = Field(
        default=None, description="required when sql reads nl.v_bill_savings: the plants and months to load; else null")

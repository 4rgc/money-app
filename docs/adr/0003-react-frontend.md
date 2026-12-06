# 0003: Vite + React + TypeScript + shadcn/ui frontend

Status: accepted
Date: 2026-12-03

## Decision

The frontend in `frontend/` uses Vite, React, strict TypeScript, shadcn/ui and Tailwind semantic tokens. Python serves the built assets in production, so no Node runtime runs alongside the app. Vite development binds to loopback and proxies `/api` to the Python service. Use shadcn primitives instead of hand-built overlays and forms. The original dependency-free page in `web/` stays only until cutover is approved.

## Why

The original single static page mixed every workflow in one script, and splitting the file would not have changed the interaction structure. A typed component stack with accessible primitives made task-focused screens practical without a framework server in production.

## Revisit if

The build toolchain becomes a maintenance burden larger than the screens it supports, or Python can no longer serve the built output safely under the existing CSP.

## Source

[build-budget-tracker design, decisions 1, 29 and 32](../../openspec/changes/build-budget-tracker/design.md#decisions)

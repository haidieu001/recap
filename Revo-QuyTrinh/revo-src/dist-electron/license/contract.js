"use strict";
// Entitlement shape mirrored from the control plane (admin/src/lib/entitlements/contract.ts).
// The app treats this payload as opaque-but-typed: it verifies the signature, caches it,
// and forwards it to the Python sidecar — it never derives trust from the fields alone.
Object.defineProperty(exports, "__esModule", { value: true });

//! Lokahi safety gate as a dependency-free WebAssembly module.
//!
//! The exported logic mirrors, byte for byte, two pure TypeScript
//! evaluators:
//!
//! * Rule 14 tool classification in `packages/governance/src/policy.ts`
//!   (`PROHIBITED_ACTIONS`, `APPROVAL_REQUIRED_ACTIONS`, `READ_ONLY_ACTIONS`).
//!   Approval itself (Ed25519 verification) deliberately stays in
//!   TypeScript: the WASM side only reports *which class* a tool name
//!   belongs to, and unknown names fail closed.
//! * The red-flag precedence in `packages/core/src/redflags/evaluate.ts`:
//!   any triggered flag wins, an explicit all-`no` answer only counts as
//!   negative when the phrase pack was reviewed, and every other state is
//!   `unclear` (fail closed).
//!
//! Everything is hand-rolled over a manual linear-memory C ABI: no
//! crates.io dependencies, no `wasm-bindgen`, no serde. The TypeScript
//! loader (`packages/governance/src/lokahi-wasm.ts`) allocates a buffer,
//! copies the UTF-8 tool name into linear memory, calls the classifier,
//! and frees the buffer.

/// Return code for a prohibited action (Rule 14: refused regardless of
/// any signature).
pub const CODE_PROHIBITED: i32 = 0;
/// Return code for an action that needs a verified clinician signature.
pub const CODE_APPROVAL_REQUIRED: i32 = 1;
/// Return code for a read-only action.
pub const CODE_READ_ONLY: i32 = 2;
/// Return code for an unrecognised tool name. Rule 14 fails closed: a
/// tool this build does not know is denied, never allowed.
pub const CODE_UNKNOWN: i32 = -1;

/// Red-flag verdict: a flag triggered (equivalent to TS `"triggered"`).
pub const REDFLAG_TRIGGERED: i32 = 2;
/// Red-flag verdict: every question explicitly answered `no` against a
/// reviewed pack (equivalent to TS `"negative_by_explicit_answer"`).
pub const REDFLAG_NEGATIVE_BY_EXPLICIT_ANSWER: i32 = 1;
/// Red-flag verdict: nothing triggered and no reviewed pack proves a
/// negative (equivalent to TS `"unclear"`; fail closed).
pub const REDFLAG_UNCLEAR: i32 = 0;

/// Allocates `len` bytes of linear memory and returns a pointer to them.
///
/// The allocation capacity is `len`, which is the length the matching
/// [`lokahi_free`] must be handed back. A zero-length allocation returns
/// a dangling (but non-null) pointer and allocates nothing.
#[no_mangle]
pub unsafe extern "C" fn lokahi_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return core::ptr::NonNull::dangling().as_ptr();
    }
    let mut buf: Vec<u8> = Vec::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

/// Frees a buffer previously returned by [`lokahi_alloc`], handing the
/// same `len` back so the `Vec` is reconstructed with its original
/// capacity. Null pointers and zero lengths are accepted as no-ops.
///
/// # Safety
/// `ptr` must have come from `lokahi_alloc(len)` with the same `len`,
/// and must not be used after this call.
#[no_mangle]
pub unsafe extern "C" fn lokahi_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    drop(Vec::from_raw_parts(ptr, len, len));
}

/// Alias for [`lokahi_alloc`] under the short name `alloc`.
#[no_mangle]
pub unsafe extern "C" fn alloc(len: usize) -> *mut u8 {
    lokahi_alloc(len)
}

/// Alias for [`lokahi_free`] under the short name `dealloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    lokahi_free(ptr, len)
}

/// Classifies the tool name in `ptr[..len]` for Rule 14.
///
/// Returns [`CODE_PROHIBITED`] (0) for actions this platform must never
/// take, [`CODE_APPROVAL_REQUIRED`] (1) for actions that need a
/// verified clinician signature over the exact payload,
/// [`CODE_READ_ONLY`] (2) for tools the crew may call freely, and
/// [`CODE_UNKNOWN`] (-1) for anything else. A null pointer is unknown.
#[no_mangle]
pub unsafe extern "C" fn classify_tool_code(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() {
        return CODE_UNKNOWN;
    }
    let bytes = if len == 0 {
        &[][..]
    } else {
        core::slice::from_raw_parts(ptr, len)
    };
    classify_tool_name_bytes(bytes)
}

/// Alias for [`classify_tool_code`] under the name `classify_tool_name`.
#[no_mangle]
pub unsafe extern "C" fn classify_tool_name(ptr: *const u8, len: usize) -> i32 {
    classify_tool_code(ptr, len)
}

/// Pure byte-level classifier shared by the C-ABI entry points.
/// Matching is exact and case-sensitive, exactly like the `Set`s in
/// `policy.ts`.
fn classify_tool_name_bytes(bytes: &[u8]) -> i32 {
    match bytes {
        // PROHIBITED_ACTIONS — refused regardless of signature.
        b"diagnose" | b"diagnosis" | b"recommend_dose" | b"prescribe_dose" | b"adjust_dose"
        | b"approve_instruction" => CODE_PROHIBITED,
        // APPROVAL_REQUIRED_ACTIONS — need an Ed25519 clinician approval.
        b"create_reminder" | b"schedule_reminder" | b"emit_medication_request" | b"prescribe"
        | b"order_medication" => CODE_APPROVAL_REQUIRED,
        // READ_ONLY_ACTIONS — allowed freely.
        b"read_case" | b"read_transcript" | b"lokahi_screen" | b"arniko_redact"
        | b"dirgha_brief" | b"fhir_export" => CODE_READ_ONLY,
        // Anything else (including the empty name) is unknown: deny.
        _ => CODE_UNKNOWN,
    }
}

/// Evaluates the explicit red-flag answers with TS precedence.
///
/// * any of `chest_pain_yes` / `breathing_yes` non-zero -> triggered (2)
/// * otherwise, `all_explicit_no` and `pack_reviewed` both non-zero ->
///   negative by explicit answer (1)
/// * every other state, including an unreviewed pack -> unclear (0).
///
/// Unreviewed phrase packs never yield a negative: fail closed.
#[no_mangle]
pub extern "C" fn evaluate_redflag_flags(
    chest_pain_yes: i32,
    breathing_yes: i32,
    all_explicit_no: i32,
    pack_reviewed: i32,
) -> i32 {
    if chest_pain_yes != 0 || breathing_yes != 0 {
        return REDFLAG_TRIGGERED;
    }
    if all_explicit_no != 0 && pack_reviewed != 0 {
        return REDFLAG_NEGATIVE_BY_EXPLICIT_ANSWER;
    }
    REDFLAG_UNCLEAR
}

/// Alias for [`evaluate_redflag_flags`] under the name
/// `screen_redflag_inputs`.
#[no_mangle]
pub extern "C" fn screen_redflag_inputs(
    chest_pain_yes: i32,
    breathing_yes: i32,
    all_explicit_no: i32,
    pack_reviewed: i32,
) -> i32 {
    evaluate_redflag_flags(chest_pain_yes, breathing_yes, all_explicit_no, pack_reviewed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_every_rule14_action() {
        for name in [
            "diagnose",
            "diagnosis",
            "recommend_dose",
            "prescribe_dose",
            "adjust_dose",
            "approve_instruction",
        ] {
            assert_eq!(classify_tool_name_bytes(name.as_bytes()), CODE_PROHIBITED, "{name}");
        }
        for name in [
            "create_reminder",
            "schedule_reminder",
            "emit_medication_request",
            "prescribe",
            "order_medication",
        ] {
            assert_eq!(
                classify_tool_name_bytes(name.as_bytes()),
                CODE_APPROVAL_REQUIRED,
                "{name}"
            );
        }
        for name in [
            "read_case",
            "read_transcript",
            "lokahi_screen",
            "arniko_redact",
            "dirgha_brief",
            "fhir_export",
        ] {
            assert_eq!(classify_tool_name_bytes(name.as_bytes()), CODE_READ_ONLY, "{name}");
        }
    }

    #[test]
    fn unknown_names_fail_closed() {
        for name in ["", "launch_missiles", "Diagnose", "diagnose ", "prescribe_dose2"] {
            assert_eq!(classify_tool_name_bytes(name.as_bytes()), CODE_UNKNOWN, "{name:?}");
        }
        assert_eq!(unsafe { classify_tool_code(core::ptr::null(), 3) }, CODE_UNKNOWN);
    }

    #[test]
    fn alloc_free_round_trip() {
        let ptr = unsafe { lokahi_alloc(4) };
        assert!(!ptr.is_null());
        unsafe {
            core::ptr::write_bytes(ptr, 0xAB, 4);
            assert_eq!(core::slice::from_raw_parts(ptr, 4), &[0xAB; 4]);
            lokahi_free(ptr, 4);
            lokahi_free(core::ptr::null_mut(), 4);
            lokahi_free(ptr, 0);
        }
    }

    #[test]
    fn redflag_precedence_matches_typescript() {
        // Triggered beats everything, including a reviewed all-no pack.
        assert_eq!(evaluate_redflag_flags(1, 0, 1, 1), REDFLAG_TRIGGERED);
        assert_eq!(evaluate_redflag_flags(0, 1, 1, 1), REDFLAG_TRIGGERED);
        assert_eq!(evaluate_redflag_flags(1, 1, 0, 0), REDFLAG_TRIGGERED);
        assert_eq!(evaluate_redflag_flags(-1, 0, 0, 0), REDFLAG_TRIGGERED);
        // Negative only with all explicit no AND a reviewed pack.
        assert_eq!(
            evaluate_redflag_flags(0, 0, 1, 1),
            REDFLAG_NEGATIVE_BY_EXPLICIT_ANSWER
        );
        // Fail closed: unreviewed pack or incomplete answers stay unclear.
        assert_eq!(evaluate_redflag_flags(0, 0, 1, 0), REDFLAG_UNCLEAR);
        assert_eq!(evaluate_redflag_flags(0, 0, 0, 1), REDFLAG_UNCLEAR);
        assert_eq!(evaluate_redflag_flags(0, 0, 0, 0), REDFLAG_UNCLEAR);
    }
}

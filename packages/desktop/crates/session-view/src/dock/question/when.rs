//! Dynamic visibility (`when`) evaluation for session form questions, matching
//! `packages/core/src/form.ts` and TUI's `FormPrompt`.

use std::borrow::Cow;
use std::collections::HashMap;

use opencode_kit::model::{Field, FieldKind, FieldWhen, FieldWhenValue};
use serde_json::Value;

use super::Dock;

fn field_value(d: &Dock, form_id: &str, f: &Field) -> Option<Value> {
    let k = format!("{form_id}/{}", f.key);
    let typed = d
        .typed
        .get(&k)
        .filter(|_| d.custom_on(&k))
        .map(|t| t.text.trim().to_owned())
        .filter(|t| !t.is_empty());
    let picks = d.picks.get(&k).map_or(&[][..], Vec::as_slice);
    match f.kind {
        FieldKind::Multi => {
            let mut all = picks.to_vec();
            all.extend(typed);
            (!all.is_empty()).then(|| Value::from(all))
        }
        FieldKind::Boolean => picks.first().map(|v| Value::Bool(v == "true")),
        FieldKind::Number => typed
            .and_then(|t| t.parse::<f64>().ok())
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number),
        FieldKind::Text => typed.or_else(|| picks.first().cloned()).map(Value::from),
    }
}

fn when_matches(when: &FieldWhen, value: &Value) -> bool {
    let hit = match (&when.value, value) {
        (FieldWhenValue::String(want), Value::String(got)) => got == want,
        (FieldWhenValue::String(want), Value::Array(items)) => {
            items.iter().any(|item| item.as_str() == Some(want.as_str()))
        }
        (FieldWhenValue::Bool(want), Value::Bool(got)) => got == want,
        (FieldWhenValue::Number(want), Value::Number(got)) => got.as_f64() == Some(*want),
        _ => false,
    };
    if when.equal { hit } else { !hit }
}

fn is_active(field: &Field, resolved: &HashMap<&str, Value>) -> bool {
    field
        .when
        .iter()
        .all(|w| resolved.get(w.key.as_str()).is_some_and(|v| when_matches(w, v)))
}

/// Returns the fields currently active for `form_id` given the answers in `d`.
/// Borrows `fields` with zero allocations when no field carries a `when` condition.
pub(super) fn active_fields<'a>(d: &Dock, form_id: &str, fields: &'a [Field]) -> Cow<'a, [Field]> {
    if fields.iter().all(|f| f.when.is_empty()) {
        return Cow::Borrowed(fields);
    }
    let mut resolved = HashMap::with_capacity(fields.len());
    let mut active = Vec::with_capacity(fields.len());
    for f in fields {
        if is_active(f, &resolved) {
            if let Some(v) = field_value(d, form_id, f) {
                resolved.insert(f.key.as_str(), v);
            }
            active.push(f.clone());
        }
    }
    Cow::Owned(active)
}

/// Borrows the `tab`-th active field without cloning any `Field`.
pub(super) fn active_field_at<'a>(
    d: &Dock,
    form_id: &str,
    fields: &'a [Field],
    tab: usize,
) -> Option<&'a Field> {
    if fields.iter().all(|f| f.when.is_empty()) {
        return fields.get(tab);
    }
    let mut resolved = HashMap::with_capacity(fields.len());
    let mut seen = 0usize;
    for f in fields {
        if is_active(f, &resolved) {
            if seen == tab {
                return Some(f);
            }
            seen += 1;
            if let Some(v) = field_value(d, form_id, f) {
                resolved.insert(f.key.as_str(), v);
            }
        }
    }
    None
}

/// Collects answers for currently active fields only, returning `None` if an active required field
/// (or the sole active field) is unanswered.
pub(super) fn answer(d: &Dock, id: &str, fields: &[Field]) -> Option<Value> {
    let mut resolved = HashMap::with_capacity(fields.len());
    let mut active_count = 0usize;
    let mut missing_required = false;
    let mut answer = serde_json::Map::new();
    for f in fields {
        if !is_active(f, &resolved) {
            continue;
        }
        active_count += 1;
        match field_value(d, id, f) {
            Some(v) => {
                resolved.insert(f.key.as_str(), v.clone());
                answer.insert(f.key.clone(), v);
            }
            None if f.required => missing_required = true,
            None => {}
        }
    }
    if missing_required || (active_count == 1 && answer.is_empty()) {
        return None;
    }
    Some(Value::Object(answer))
}

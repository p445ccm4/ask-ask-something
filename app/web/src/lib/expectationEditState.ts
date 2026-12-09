export interface ExpectationEditTransitionInput {
  editing: boolean;
  saveInFlight: boolean;
  editable: boolean;
  hasSaveHandler: boolean;
  saving: boolean;
  isDirty: boolean;
  hasSaveError: boolean;
}

export interface ExpectationEditTransitionResult {
  editing: boolean;
  saveInFlight: boolean;
}

/**
 * Resolves inline edit-mode state transitions for ExpectationCommentCard.
 *
 * Keeps inline editing open after the user clicks the expectation bubble
 * (while `isDirty` is still false), tracks when a save actually entered
 * the in-flight `saving` state, and exits edit mode only once that save
 * completes cleanly (or when editing becomes disabled).
 */
export function resolveExpectationEditTransition(
  input: ExpectationEditTransitionInput
): ExpectationEditTransitionResult {
  const {
    editing,
    saveInFlight,
    editable,
    hasSaveHandler,
    saving,
    isDirty,
    hasSaveError,
  } = input;

  if (!editable || !hasSaveHandler) {
    return { editing: false, saveInFlight: false };
  }

  if (saving) {
    return { editing, saveInFlight: true };
  }

  if (saveInFlight) {
    if (hasSaveError) {
      return { editing, saveInFlight: false };
    }
    if (!isDirty) {
      return { editing: false, saveInFlight: false };
    }
  }

  return { editing, saveInFlight };
}

// Who is signed in: the household (full access) or a view-only guest.
import { createContext, useContext } from 'react';

export const ReadOnlyContext = createContext(false);

/** True for a view-only session: hide anything that changes data or calls AI. */
export const useReadOnly = () => useContext(ReadOnlyContext);

/** Same flag for code outside React (e.g. background colour sampling, which writes). */
let readOnly = false;
export const setReadOnlyFlag = (v: boolean) => {
  readOnly = v;
};
export const isReadOnly = () => readOnly;

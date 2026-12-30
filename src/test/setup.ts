import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

// jsdom omits native dialog and scrolling methods.
HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };
HTMLElement.prototype.scrollIntoView ??= () => {};

if (typeof URL.createObjectURL !== 'function') {
  URL.createObjectURL = () => 'blob:mock-object-url';
}
if (typeof URL.revokeObjectURL !== 'function') {
  URL.revokeObjectURL = () => {};
}

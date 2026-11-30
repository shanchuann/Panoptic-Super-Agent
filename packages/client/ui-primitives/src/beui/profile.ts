/**
 * Select the Panoptic control presentation at render time.
 * @returns Whether the page is running the PCS workspace.
 */
export function usesBeUi(): boolean {
  return (globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ === true
}

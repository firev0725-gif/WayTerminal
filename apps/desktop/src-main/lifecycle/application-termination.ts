export const SUCCESSFUL_EXIT_CODE = 0;

export interface NodeProcessTerminationBoundary {
  reallyExit(exitCode: number): void;
}

export function terminateApplication(
  processBoundary: NodeProcessTerminationBoundary =
    process as unknown as NodeProcessTerminationBoundary
): void {
  processBoundary.reallyExit(SUCCESSFUL_EXIT_CODE);
}

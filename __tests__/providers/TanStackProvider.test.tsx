/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, waitFor } from "@testing-library/react";
import TanStackProvider from "@/providers/TanStackProvider";

// Mock the electron index
jest.mock("@/libs/electron/index", () => ({
  electronAPI: {
    store: {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    },
  },
  isElectron: jest.fn().mockReturnValue(false),
}));

// Mock constants
jest.mock("@/constants", () => ({
  CACHE_CONFIG: {
    staleTime: 60000,
    gcTime: 300000,
  },
}));

// Mock queryOnlineManager
jest.mock("@/libs/queryOnlineManager", () => ({
  setupOnlineManager: jest.fn(),
  setupFocusManager: jest.fn(),
  setupMutationResume: jest.fn().mockReturnValue(() => {}),
}));

describe("TanStackProvider", () => {
  it("should render children", () => {
    const { getByText } = render(
      <TanStackProvider>
        <div>Child Content</div>
      </TanStackProvider>
    );
    expect(getByText("Child Content")).toBeInTheDocument();
  });

  it("should setup online manager on mount", async () => {
    const { setupOnlineManager } = require("@/libs/queryOnlineManager");
    render(
      <TanStackProvider>
        <div>Child</div>
      </TanStackProvider>
    );
    await waitFor(() => {
      expect(setupOnlineManager).toHaveBeenCalled();
    });
  });

  it("再マウント（StrictMode相当）時に setupMutationResume が再登録される", async () => {
    const {
      setupMutationResume,
    } = require("@/libs/queryOnlineManager");
    const mockUnsubscribe = jest.fn();
    setupMutationResume.mockReturnValue(mockUnsubscribe);
    setupMutationResume.mockClear();

    const { unmount } = render(
      <TanStackProvider>
        <div>First</div>
      </TanStackProvider>
    );

    await waitFor(() => {
      expect(setupMutationResume).toHaveBeenCalledTimes(1);
    });

    unmount();
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);

    render(
      <TanStackProvider>
        <div>Second</div>
      </TanStackProvider>
    );

    await waitFor(() => {
      expect(setupMutationResume).toHaveBeenCalledTimes(2);
    });
  });
});

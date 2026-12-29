/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, waitFor } from "@testing-library/react";
import TanStackProvider from "@/providers/TanStackProvider";
import { CACHE_CONFIG } from "@/constants";

let capturedPersistProps: any = null;
jest.mock("@tanstack/react-query-persist-client", () => {
  const actual = jest.requireActual("@tanstack/react-query-persist-client");
  return {
    ...actual,
    PersistQueryClientProvider: (props: any) => {
      capturedPersistProps = props;
      return <actual.PersistQueryClientProvider {...props} />;
    },
  };
});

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
  beforeEach(() => {
    capturedPersistProps = null;
  });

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

  it("PersistQueryClientProvider の maxAge を gcTime に揃え buster を設定する", () => {
    render(
      <TanStackProvider>
        <div>Persisted</div>
      </TanStackProvider>
    );

    expect(capturedPersistProps).not.toBeNull();
    expect(capturedPersistProps.persistOptions.maxAge).toBe(CACHE_CONFIG.gcTime);
    expect(typeof capturedPersistProps.persistOptions.buster).toBe("string");
    expect(capturedPersistProps.persistOptions.buster.length).toBeGreaterThan(0);
  });

  it("queries は offlineFirst、mutations はオンライン必須の online に設定される", () => {
    render(
      <TanStackProvider>
        <div>Defaults</div>
      </TanStackProvider>
    );

    const defaults = capturedPersistProps.client.getDefaultOptions();
    expect(defaults.queries.networkMode).toBe("offlineFirst");
    expect(defaults.mutations.networkMode).toBe("online");
  });
});

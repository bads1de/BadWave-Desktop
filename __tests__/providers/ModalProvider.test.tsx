/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import ModalProvider from "@/providers/ModalProvider";
import useAuthModal from "@/hooks/auth/useAuthModal";
import useUploadModal from "@/hooks/modal/useUploadModal";
import usePlaylistModal from "@/hooks/modal/usePlaylistModal";
import useSpotlightModal from "@/hooks/modal/useSpotlightModal";
import useSpotLightUploadModal from "@/hooks/modal/useSpotLightUpload";
import usePulseUploadModal from "@/hooks/modal/usePulseUploadModal";

// Mock all modal components
jest.mock("@/components/modals/AuthModal", () => () => (
  <div data-testid="auth-modal" />
));
jest.mock("@/components/modals/PlaylistModal", () => () => (
  <div data-testid="playlist-modal" />
));
jest.mock("@/components/modals/SpotlightModal", () => () => (
  <div data-testid="spotlight-modal" />
));
jest.mock("@/components/modals/UploadModal", () => () => (
  <div data-testid="upload-modal" />
));
jest.mock("@/components/modals/SpotlightUploadModal", () => () => (
  <div data-testid="spotlight-upload-modal" />
));
jest.mock("@/components/modals/PulseUploadModal", () => () => (
  <div data-testid="pulse-upload-modal" />
));

describe("ModalProvider", () => {
  beforeEach(() => {
    useAuthModal.setState({ isOpen: false });
    useUploadModal.setState({ isOpen: false });
    usePlaylistModal.setState({ isOpen: false });
    useSpotlightModal.setState({ isOpen: false });
    useSpotLightUploadModal.setState({ isOpen: false });
    usePulseUploadModal.setState({ isOpen: false });
  });

  it("should not render closed modals on initial mount", () => {
    render(<ModalProvider />);

    expect(screen.queryByTestId("auth-modal")).not.toBeInTheDocument();
    expect(screen.queryByTestId("upload-modal")).not.toBeInTheDocument();
    expect(screen.queryByTestId("playlist-modal")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-modal")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("spotlight-upload-modal"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("pulse-upload-modal")).not.toBeInTheDocument();
  });

  it("should render modals when their store isOpen becomes true", async () => {
    useAuthModal.setState({ isOpen: true });
    useUploadModal.setState({ isOpen: true });
    usePlaylistModal.setState({ isOpen: true });
    useSpotlightModal.setState({ isOpen: true });
    useSpotLightUploadModal.setState({ isOpen: true });
    usePulseUploadModal.setState({ isOpen: true });

    render(<ModalProvider />);

    await waitFor(() => {
      expect(screen.getByTestId("auth-modal")).toBeInTheDocument();
      expect(screen.getByTestId("upload-modal")).toBeInTheDocument();
      expect(screen.getByTestId("playlist-modal")).toBeInTheDocument();
      expect(screen.getByTestId("spotlight-modal")).toBeInTheDocument();
      expect(screen.getByTestId("spotlight-upload-modal")).toBeInTheDocument();
      expect(screen.getByTestId("pulse-upload-modal")).toBeInTheDocument();
    });
  });
});

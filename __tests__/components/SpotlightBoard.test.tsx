/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import SpotlightBoard from "@/components/SpotlightBoard";
import useSpotlightModal from "@/hooks/modal/useSpotlightModal";
import useVolumeStore from "@/hooks/stores/useVolumeStore";
import { useNetworkStatus } from "@/hooks/utils/useNetworkStatus";

jest.mock("@/hooks/modal/useSpotlightModal");
jest.mock("@/hooks/stores/useVolumeStore");
jest.mock("@/hooks/utils/useNetworkStatus");
jest.mock("@/hooks/utils/useHoverArrows", () => () => ({
  showArrows: false,
  onMouseEnter: jest.fn(),
  onMouseLeave: jest.fn(),
}));
jest.mock("@/components/common/ScrollableContainer", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe("SpotlightBoard", () => {
  const mockOnOpen = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useSpotlightModal as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = { onOpen: mockOnOpen };
        return selector ? selector(state) : state;
      },
    );
    (useVolumeStore as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = { volume: 0.6 };
        return selector ? selector(state) : state;
      },
    );
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: true });
  });

  it("thumbnail_path ありは poster + preload='none'、なしは preload='metadata' にする", () => {
    const items = [
      {
        id: "1",
        title: "With Thumb",
        author: "A",
        video_path: "https://example.com/v1.mp4",
        thumbnail_path: "https://example.com/t1.jpg",
      },
      {
        id: "2",
        title: "No Thumb",
        author: "B",
        video_path: "https://example.com/v2.mp4",
      },
    ];

    const { container } = render(<SpotlightBoard spotlightData={items as any} />);
    const videos = container.querySelectorAll("video");
    expect(videos).toHaveLength(2);

    expect(videos[0]).toHaveAttribute("poster", "https://example.com/t1.jpg");
    expect(videos[0]).toHaveAttribute("preload", "none");

    expect(videos[1]).not.toHaveAttribute("poster");
    expect(videos[1]).toHaveAttribute("preload", "metadata");
  });

  it("useSpotlightModal と useVolumeStore をセレクタ付きでのみ購読する", () => {
    render(
      <SpotlightBoard
        spotlightData={[
          {
            id: "1",
            title: "One",
            author: "A",
            video_path: "https://example.com/v1.mp4",
          } as any,
        ]}
      />,
    );

    expect(useSpotlightModal).toHaveBeenCalled();
    expect(
      (useSpotlightModal as unknown as jest.Mock).mock.calls.every(
        ([selector]) => typeof selector === "function",
      ),
    ).toBe(true);

    expect(useVolumeStore).toHaveBeenCalled();
    expect(
      (useVolumeStore as unknown as jest.Mock).mock.calls.every(
        ([selector]) => typeof selector === "function",
      ),
    ).toBe(true);
  });

  it("オフライン時は video 要素を描画せずクリックでもモーダルを開かない", () => {
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false });

    const { container } = render(
      <SpotlightBoard
        spotlightData={[
          {
            id: "1",
            title: "Offline Item",
            author: "A",
            video_path: "https://example.com/v1.mp4",
          } as any,
        ]}
      />,
    );

    expect(container.querySelectorAll("video")).toHaveLength(0);
    const card = container.querySelector(".aspect-\\[9\\/16\\]");
    expect(card).not.toBeNull();
    fireEvent.click(card!);
    expect(mockOnOpen).not.toHaveBeenCalled();
  });
});

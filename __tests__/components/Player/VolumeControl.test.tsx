import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import VolumeControl from "@/components/player/VolumeControl";
import useVolumeStore from "@/hooks/stores/useVolumeStore";

jest.mock("@/hooks/stores/useVolumeStore");

describe("VolumeControl", () => {
  const mockSetVolume = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();

    (useVolumeStore as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = {
          volume: 0.8,
          setVolume: mockSetVolume,
        };
        return selector ? selector(state) : state;
      },
    );
  });

  it("renders volume icon", () => {
    const { container } = render(<VolumeControl />);
    const svg = container.querySelector("svg");
    expect(svg).toBeInTheDocument();
  });

  it("shows slider when icon is clicked", () => {
    const { container } = render(<VolumeControl />);
    const svg = container.querySelector("svg");
    if (svg) fireEvent.click(svg);
    const slider = screen.getByRole("slider");
    expect(slider).toBeInTheDocument();
  });

  it("shows volume percentage", () => {
    render(<VolumeControl />);
    expect(screen.getByText("80%")).toBeInTheDocument();
  });

  it("shows mute icon when volume is 0", () => {
    (useVolumeStore as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = {
          volume: 0,
          setVolume: mockSetVolume,
        };
        return selector ? selector(state) : state;
      },
    );

    const { container } = render(<VolumeControl />);
    const svg = container.querySelector("svg");
    expect(svg).toBeInTheDocument();
  });

  it("useVolumeStore をセレクタ付きでのみ購読する", () => {
    render(<VolumeControl />);
    expect(useVolumeStore).toHaveBeenCalled();
    expect(
      (useVolumeStore as unknown as jest.Mock).mock.calls.every(
        ([selector]) => typeof selector === "function",
      ),
    ).toBe(true);
  });

  it("スライダーが閉じている間は backdrop-blur-xl を外し、開いたときのみ付与する", () => {
    const { container } = render(<VolumeControl />);
    const popover = screen.getByText("80%").closest("div.absolute");
    expect(popover).not.toBeNull();
    expect(popover).not.toHaveClass("backdrop-blur-xl");

    const svg = container.querySelector("svg");
    if (svg) fireEvent.click(svg);

    expect(popover).toHaveClass("backdrop-blur-xl");
  });
});

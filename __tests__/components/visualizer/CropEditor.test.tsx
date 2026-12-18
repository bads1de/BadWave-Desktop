/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import CropEditor from "@/components/visualizer/CropEditor";
import type { VisualizerCrop } from "@/types/local";

const loadImage = () => {
  const img = document.querySelector("img");
  if (!img) throw new Error("image not found");
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    value: 1600,
  });
  Object.defineProperty(img, "naturalHeight", {
    configurable: true,
    value: 900,
  });
  fireEvent.load(img);
};

const mockRect = () =>
  ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 320,
    bottom: 320,
    width: 320,
    height: 320,
    toJSON: () => ({}),
  }) as DOMRect;

describe("CropEditor", () => {
  beforeAll(() => {
    if (typeof window.PointerEvent === "undefined") {
      // jsdom には PointerEvent が無いため MouseEvent で代用する
      // @ts-expect-error - test polyfill
      window.PointerEvent = MouseEvent;
    }
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
      configurable: true,
      value: jest.fn().mockReturnValue(true),
    });
  });

  it("shows the crop preview and zoom", () => {
    const onChange = jest.fn();
    const onImageSize = jest.fn();
    render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 1 }}
        onChange={onChange}
        onImageSize={onImageSize}
      />,
    );

    expect(screen.getByText(/CROP_PREVIEW/)).toBeInTheDocument();
    loadImage();
    expect(onImageSize).toHaveBeenCalledWith(1600, 900);
    expect(screen.getByText(/ZOOM 100%/)).toBeInTheDocument();
  });

  it("displays magnification zoom percentage (scale=0.5 -> ZOOM 200%)", () => {
    render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 0.5 }}
        onChange={jest.fn()}
      />,
    );
    loadImage();
    expect(screen.getByText(/ZOOM 200%/)).toBeInTheDocument();
  });

  it("drags the crop square and clamps to the image", () => {
    const onChange = jest.fn();
    render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 1 }}
        onChange={onChange}
      />,
    );
    loadImage();

    const slider = screen.getByRole("slider", { name: "クロップ位置" });
    fireEvent.pointerDown(slider, { clientX: 160, clientY: 160, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 220, clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 220, clientY: 160, pointerId: 1 });

    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(last.centerX).toBeGreaterThan(0.5);
    expect(last.centerX).toBeLessThanOrEqual(0.72);
    expect(last.centerY).toBeCloseTo(0.5, 5);
  });

  it("keeps crop editor mounted and completes drag even when parent passes inline onImageSize on every render", () => {
    const sizeSpy = jest.fn();
    const Wrapper: React.FC = () => {
      const [crop, setCrop] = useState<VisualizerCrop>({
        centerX: 0.5,
        centerY: 0.5,
        scale: 1,
      });
      return (
        <div>
          <span data-testid="center-x">{crop.centerX.toFixed(3)}</span>
          <CropEditor
            imageUrl="https://example.com/cover.jpg"
            crop={crop}
            onChange={setCrop}
            onImageSize={(w, h) => sizeSpy(w, h)}
          />
        </div>
      );
    };

    render(<Wrapper />);
    loadImage();

    const slider = screen.getByRole("slider", { name: "クロップ位置" });
    fireEvent.pointerDown(slider, { clientX: 160, clientY: 160, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 190, clientY: 160, pointerId: 1 });
    expect(screen.getByRole("slider", { name: "クロップ位置" })).toBe(slider);
    fireEvent.pointerMove(slider, { clientX: 220, clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 220, clientY: 160, pointerId: 1 });

    expect(Number(screen.getByTestId("center-x").textContent)).toBeGreaterThan(
      0.55,
    );
    expect(screen.queryByText(/画像を読み込み中/)).not.toBeInTheDocument();
  });

  it("zooms in on wheel up (preventDefault active) and zooms out on wheel down", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 1 }}
        onChange={onChange}
      />,
    );
    loadImage();

    const app = screen.getByRole("application");
    jest.spyOn(app, "getBoundingClientRect").mockReturnValue(mockRect());

    const zoomInEvent = new WheelEvent("wheel", {
      deltaY: -200,
      clientX: 160,
      clientY: 160,
      bubbles: true,
      cancelable: true,
    });
    app.dispatchEvent(zoomInEvent);

    expect(zoomInEvent.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalled();
    const zoomedIn = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(zoomedIn.scale).toBeLessThan(1);

    rerender(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 0.5 }}
        onChange={onChange}
      />,
    );
    const zoomOutEvent = new WheelEvent("wheel", {
      deltaY: 200,
      clientX: 160,
      clientY: 160,
      bubbles: true,
      cancelable: true,
    });
    app.dispatchEvent(zoomOutEvent);
    const zoomedOut = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(zoomedOut.scale).toBeGreaterThan(0.5);
  });

  it("zooms in with + and zooms out with - via keyboard", () => {
    const onChange = jest.fn();
    render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.5, centerY: 0.5, scale: 0.6 }}
        onChange={onChange}
      />,
    );
    loadImage();

    const slider = screen.getByRole("slider", { name: "クロップ位置" });
    fireEvent.keyDown(slider, { key: "+" });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scale: expect.closeTo(0.58, 5) }),
    );

    fireEvent.keyDown(slider, { key: "-" });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scale: expect.closeTo(0.62, 5) }),
    );
  });

  it("resets to the full image", () => {
    const onChange = jest.fn();
    render(
      <CropEditor
        imageUrl="https://example.com/cover.jpg"
        crop={{ centerX: 0.2, centerY: 0.2, scale: 0.5 }}
        onChange={onChange}
      />,
    );
    loadImage();

    fireEvent.click(screen.getByRole("button", { name: /全体/ }));
    expect(onChange).toHaveBeenCalledWith({
      centerX: 0.5,
      centerY: 0.5,
      scale: 1,
    });
  });
});

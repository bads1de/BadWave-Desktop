"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import useAuthModal from "@/hooks/auth/useAuthModal";
import useUploadModal from "@/hooks/modal/useUploadModal";
import usePlaylistModal from "@/hooks/modal/usePlaylistModal";
import useSpotlightModal from "@/hooks/modal/useSpotlightModal";
import useSpotLightUploadModal from "@/hooks/modal/useSpotLightUpload";
import usePulseUploadModal from "@/hooks/modal/usePulseUploadModal";

const AuthModal = dynamic(() => import("@/components/modals/AuthModal"), {
  ssr: false,
});
const UploadModal = dynamic(() => import("@/components/modals/UploadModal"), {
  ssr: false,
});
const PlaylistModal = dynamic(
  () => import("@/components/modals/PlaylistModal"),
  { ssr: false },
);
const SpotlightModal = dynamic(
  () => import("@/components/modals/SpotlightModal"),
  { ssr: false },
);
const SpotlightUploadModal = dynamic(
  () => import("@/components/modals/SpotlightUploadModal"),
  { ssr: false },
);
const PulseUploadModal = dynamic(
  () => import("@/components/modals/PulseUploadModal"),
  { ssr: false },
);

const ModalProvider: React.FC = () => {
  // ハイドレーションエラーを防ぐため、クライアントでのマウント後にのみモーダルを描画する
  const isMounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const isAuthOpen = useAuthModal((s) => s.isOpen);
  const isUploadOpen = useUploadModal((s) => s.isOpen);
  const isPlaylistOpen = usePlaylistModal((s) => s.isOpen);
  const isSpotlightOpen = useSpotlightModal((s) => s.isOpen);
  const isSpotlightUploadOpen = useSpotLightUploadModal((s) => s.isOpen);
  const isPulseUploadOpen = usePulseUploadModal((s) => s.isOpen);

  if (!isMounted) {
    return null;
  }

  return (
    <>
      {isAuthOpen && <AuthModal />}
      {isUploadOpen && <UploadModal />}
      {isPlaylistOpen && <PlaylistModal />}
      {isSpotlightOpen && <SpotlightModal />}
      {isSpotlightUploadOpen && <SpotlightUploadModal />}
      {isPulseUploadOpen && <PulseUploadModal />}
    </>
  );
};

export default ModalProvider;

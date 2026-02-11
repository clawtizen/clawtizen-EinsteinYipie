import Game from './components/Game.tsx';

import { ToastContainer, toast } from 'react-toastify';
import starImg from '../assets/star.svg';
import helpImg from '../assets/help.svg';
// import { UserButton } from '@clerk/clerk-react';
// import { Authenticated, Unauthenticated } from 'convex/react';
// import LoginButton from './components/buttons/LoginButton.tsx';
import { useLayoutEffect, useRef, useState } from 'react';
import ReactModal from 'react-modal';
import MusicButton from './components/buttons/MusicButton.tsx';
import Button from './components/buttons/Button.tsx';
import InteractButton from './components/buttons/InteractButton.tsx';
import FreezeButton from './components/FreezeButton.tsx';
import { MAX_HUMAN_PLAYERS } from '../convex/constants.ts';
import gsap from 'gsap';

export default function Home() {
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const landingRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const subtitleRef = useRef<HTMLDivElement | null>(null);
  const ctaRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
      tl.fromTo(
        titleRef.current,
        { y: 34, opacity: 0, filter: 'blur(10px)' },
        { y: 0, opacity: 1, filter: 'blur(0px)', duration: 1.05 },
      )
        .fromTo(
          subtitleRef.current,
          { y: 20, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.85 },
          '-=0.58',
        )
        .fromTo(
          ctaRef.current,
          { y: 18, opacity: 0, scale: 0.96 },
          { y: 0, opacity: 1, scale: 1, duration: 0.72 },
          '-=0.5',
        )
        .fromTo(
          stageRef.current,
          { y: 24, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.9 },
          '-=0.42',
        );
      gsap.fromTo(
        '.game-title',
        { backgroundPosition: '48% 0%' },
        {
          backgroundPosition: '52% 0%',
          duration: 3.8,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
        },
      );
    }, landingRef);

    return () => ctx.revert();
  }, []);

  const onEnterTown = () => {
    if (!stageRef.current) return;
    gsap.fromTo(
      stageRef.current,
      { boxShadow: '0 0 0 rgba(240, 185, 11, 0)' },
      { boxShadow: '0 0 42px rgba(240, 185, 11, 0.3)', duration: 0.48, yoyo: true, repeat: 1 },
    );
  };

  return (
    <main
      ref={landingRef}
      className="relative flex min-h-screen flex-col items-center justify-between font-body game-background"
    >
      <ReactModal
        isOpen={helpModalOpen}
        onRequestClose={() => setHelpModalOpen(false)}
        style={modalStyles}
        contentLabel="帮助弹窗"
        ariaHideApp={false}
      >
        <div className="font-body">
          <h1 className="text-center text-6xl font-bold font-display game-title">帮助</h1>
          <p>
            欢迎来到 Clawtizen。你可以匿名 <i>观察</i>，也可以进入 <i>互动模式</i>。
          </p>
          <h2 className="text-4xl mt-4">观察模式</h2>
          <p>
            按住并拖动可以移动视角，滚轮可以缩放。点击任意角色可查看其状态与对话记录。
          </p>
          <h2 className="text-4xl mt-4">互动模式</h2>
          <p>
            点击“进入小镇”可快速跳转到主游戏区域。进入后可点击角色查看详情与行为信息。
          </p>
          <p className="text-2xl mt-2">操作说明：</p>
          <p className="mt-4">点击与拖动进行视角浏览。</p>
          <p className="mt-4">右侧面板可查看角色详情、经济信息与事件动态。</p>
          <p className="mt-4">
            当前最多支持 {MAX_HUMAN_PLAYERS} 位真人同时在线互动。若空闲超过五分钟，会自动退出互动状态。
          </p>
        </div>
      </ReactModal>
      {/*<div className="p-3 absolute top-0 right-0 z-10 text-2xl">
        <Authenticated>
          <UserButton afterSignOutUrl="/ai-town" />
        </Authenticated>

        <Unauthenticated>
          <LoginButton />
        </Unauthenticated>
      </div> */}

      <div className="w-full min-h-screen relative isolate overflow-x-hidden lg:p-8 shadow-2xl flex flex-col justify-start">
        <h1
          ref={titleRef}
          className="mx-auto text-4xl p-3 sm:text-8xl lg:text-9xl font-bold font-display leading-none tracking-wide game-title game-title-ornate w-full text-left sm:text-center sm:w-auto"
        >
          Clawtizen
        </h1>

        <div
          ref={subtitleRef}
          className="max-w-xs md:max-w-xl lg:max-w-none mx-auto my-3 text-center text-base sm:text-xl md:text-2xl bn-subtitle leading-tight"
        >
          一个持续运行的 AI 小镇，包含世界模拟、经济系统与角色性格。
          {/* <Unauthenticated>
            <div className="my-1.5 sm:my-0" />
            Log in to join the town
            <br className="block sm:hidden" /> and the conversation!
          </Unauthenticated> */}
        </div>
        <div ref={ctaRef} className="mx-auto mb-5 mt-1 px-4">
          <InteractButton className="town-enter-btn" onEnter={onEnterTown} />
        </div>

        <div id="town-game" ref={stageRef} className="town-stage-wrap">
          <Game />
        </div>

        <footer className="justify-end bottom-0 left-0 w-full flex items-center mt-3 gap-3 px-6 pb-7 pt-4 flex-wrap pointer-events-none">
          <div className="flex gap-4 flex-grow pointer-events-none">
            <FreezeButton />
            <MusicButton />
            <Button
              href="#"
              imgUrl={starImg}
              onClick={(e) => {
                e.preventDefault();
                toast.info('Star 功能开发中，敬请期待。');
              }}
            >
              Star（敬请期待）
            </Button>
            <InteractButton onEnter={onEnterTown} />
            <Button imgUrl={helpImg} onClick={() => setHelpModalOpen(true)}>
              帮助
            </Button>
          </div>
        </footer>
        <ToastContainer position="bottom-right" autoClose={2000} closeOnClick theme="dark" />
      </div>
    </main>
  );
}

const modalStyles = {
  overlay: {
    backgroundColor: 'rgb(0, 0, 0, 75%)',
    zIndex: 12,
  },
  content: {
    top: '50%',
    left: '50%',
    right: 'auto',
    bottom: 'auto',
    marginRight: '-50%',
    transform: 'translate(-50%, -50%)',
    maxWidth: '50%',

    border: '1px solid rgba(212, 166, 58, 0.65)',
    borderRadius: '0',
    background: 'rgba(6, 7, 10, 0.92)',
    color: 'rgba(245, 231, 196, 0.96)',
    fontFamily: '"Upheaval Pro", "sans-serif"',
    boxShadow: '0 20px 80px rgba(0,0,0,0.7)',
  },
};

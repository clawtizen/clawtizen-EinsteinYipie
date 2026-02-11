import { useCallback, useEffect, useState } from 'react';
import volumeImg from '../../../assets/volume.svg';
import { sound } from '@pixi/sound';
import Button from './Button';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';

export default function MusicButton() {
  const musicUrl = useQuery(api.music.getBackgroundMusic);
  const [isPlaying, setPlaying] = useState(false);

  useEffect(() => {
    if (musicUrl) {
      try {
        // Convex queries can re-run; ensure we don't re-add the same alias and crash.
        if (typeof (sound as any).exists === 'function' && (sound as any).exists('background')) {
          sound.remove('background');
        } else {
          // If exists() isn't available, remove() is still safe.
          sound.remove('background');
        }
        sound.add('background', musicUrl).loop = true;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[music] failed to setup background sound', err);
      }
    }
  }, [musicUrl]);

  const flipSwitch = async () => {
    try {
      if (isPlaying) {
        sound.stop('background');
      } else {
        await sound.play('background');
      }
      setPlaying(!isPlaying);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[music] failed to toggle background sound', err);
    }
  };

  const handleKeyPress = useCallback(
    (event: { key: string }) => {
      if (event.key === 'm' || event.key === 'M') {
        void flipSwitch();
      }
    },
    [flipSwitch],
  );

  useEffect(() => {
    window.addEventListener('keydown', handleKeyPress);
    return () => window.removeEventListener('keydown', handleKeyPress);
  }, [handleKeyPress]);

  return (
    <>
      <Button
        onClick={() => void flipSwitch()}
        className="hidden lg:block"
        title="播放或静音背景音乐（按 M 键切换）"
        imgUrl={volumeImg}
      >
        {isPlaying ? '静音' : '音乐'}
      </Button>
    </>
  );
}

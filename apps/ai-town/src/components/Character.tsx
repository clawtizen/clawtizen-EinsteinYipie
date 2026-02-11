import { BaseTexture, ISpritesheetData, Spritesheet } from 'pixi.js';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatedSprite, Container, Graphics, Text } from '@pixi/react';
import * as PIXI from 'pixi.js';

export const Character = ({
  textureUrl,
  spritesheetData,
  x,
  y,
  orientation,
  isMoving = false,
  isThinking = false,
  isSpeaking = false,
  thoughtText,
  speechText,
  emoji = '',
  isViewer = false,
  speed = 0.1,
  visualScale = 1.35,
  onClick,
}: {
  // Path to the texture packed image.
  textureUrl: string;
  // The data for the spritesheet.
  spritesheetData: ISpritesheetData;
  // The pose of the NPC.
  x: number;
  y: number;
  orientation: number;
  isMoving?: boolean;
  // Shows a thought bubble if true.
  isThinking?: boolean;
  // Shows a speech bubble if true.
  isSpeaking?: boolean;
  thoughtText?: string;
  speechText?: string;
  emoji?: string;
  // Highlights the player.
  isViewer?: boolean;
  // The speed of the animation. Can be tuned depending on the side and speed of the NPC.
  speed?: number;
  // Visual sprite scale multiplier.
  visualScale?: number;
  onClick: () => void;
}) => {
  const [spriteSheet, setSpriteSheet] = useState<Spritesheet>();
  useEffect(() => {
    const parseSheet = async () => {
      const sheet = new Spritesheet(
        BaseTexture.from(textureUrl, {
          scaleMode: PIXI.SCALE_MODES.NEAREST,
        }),
        spritesheetData,
      );
      await sheet.parse();
      setSpriteSheet(sheet);
    };
    void parseSheet();
  }, []);

  // The first "left" is "right" but reflected.
  const roundedOrientation = Math.floor(orientation / 90);
  const direction = ['right', 'down', 'left', 'up'][roundedOrientation];

  // Prevents the animation from stopping when the texture changes
  // (see https://github.com/pixijs/pixi-react/issues/359)
  const ref = useRef<PIXI.AnimatedSprite | null>(null);
  useEffect(() => {
    if (isMoving) {
      ref.current?.play();
    }
  }, [direction, isMoving]);

  if (!spriteSheet) return null;

  let blockOffset = { x: 0, y: 0 };
  const blockShift = Math.round(20 * visualScale);
  switch (roundedOrientation) {
    case 2:
      blockOffset = { x: -blockShift, y: 0 };
      break;
    case 0:
      blockOffset = { x: blockShift, y: 0 };
      break;
    case 3:
      blockOffset = { x: 0, y: -blockShift };
      break;
    case 1:
      blockOffset = { x: 0, y: blockShift };
      break;
  }

  const statusBubbleText = isSpeaking
    ? speechText?.trim() || '正在对话...'
    : isThinking
      ? thoughtText?.trim() || '思考中...'
      : '';
  const [animatedBubbleText, setAnimatedBubbleText] = useState('');
  useEffect(() => {
    if (!statusBubbleText) {
      setAnimatedBubbleText('');
      return;
    }
    setAnimatedBubbleText((prev) => (statusBubbleText.startsWith(prev) ? prev : ''));
    const timer = setInterval(() => {
      setAnimatedBubbleText((prev) => {
        if (!statusBubbleText.startsWith(prev)) {
          return statusBubbleText.slice(0, 1);
        }
        if (prev.length >= statusBubbleText.length) {
          return prev;
        }
        return statusBubbleText.slice(0, prev.length + 1);
      });
    }, 26);
    return () => clearInterval(timer);
  }, [statusBubbleText]);

  return (
    <Container x={x} y={y} interactive={true} pointerdown={onClick} cursor="pointer">
      {statusBubbleText && animatedBubbleText && (
        <Container x={blockOffset.x} y={blockOffset.y - Math.round(38 * visualScale)}>
          <StatusBubble text={animatedBubbleText} kind={isSpeaking ? 'speech' : 'thought'} />
        </Container>
      )}
      {isViewer && <ViewerIndicator />}
      <AnimatedSprite
        ref={ref}
        isPlaying={isMoving}
        textures={spriteSheet.animations[direction]}
        animationSpeed={speed}
        scale={{ x: visualScale, y: visualScale }}
        anchor={{ x: 0.5, y: 0.5 }}
      />
      {emoji && (
        <Text
          x={0}
          y={-Math.round(24 * visualScale)}
          scale={{ x: -0.8, y: 0.8 }}
          text={emoji}
          anchor={{ x: 0.5, y: 0.5 }}
        />
      )}
    </Container>
  );
};

function StatusBubble({
  text,
  kind,
}: {
  text: string;
  kind: 'speech' | 'thought';
}) {
  const style = useMemo(
    () =>
      new PIXI.TextStyle({
        fontFamily: '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif',
        fontSize: 11,
        fill: 0x111827,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: 132,
      }),
    [],
  );
  const metrics = useMemo(() => PIXI.TextMetrics.measureText(text, style), [style, text]);
  const width = Math.max(64, Math.min(148, Math.ceil(metrics.width + 18)));
  const height = Math.max(24, Math.ceil(metrics.height + 12));
  const bgColor = kind === 'speech' ? 0xe0f2fe : 0xf3e8ff;
  const borderColor = kind === 'speech' ? 0x0284c7 : 0x7e22ce;

  const draw = useCallback(
    (g: PIXI.Graphics) => {
      g.clear();
      g.lineStyle(1.5, borderColor, 0.9);
      g.beginFill(bgColor, 0.95);
      g.drawRoundedRect(-width / 2, -height, width, height, 7);
      g.moveTo(-8, 0);
      g.lineTo(0, 8);
      g.lineTo(8, 0);
      g.closePath();
      g.endFill();
    },
    [bgColor, borderColor, height, width],
  );

  return (
    <>
      <Graphics draw={draw} />
      <Text x={0} y={-height / 2} text={text} anchor={{ x: 0.5, y: 0.5 }} style={style} />
    </>
  );
}

function ViewerIndicator() {
  const draw = useCallback((g: PIXI.Graphics) => {
    g.clear();
    g.beginFill(0xffff0b, 0.5);
    g.drawRoundedRect(-10, 10, 20, 10, 100);
    g.endFill();
  }, []);

  return <Graphics draw={draw} />;
}

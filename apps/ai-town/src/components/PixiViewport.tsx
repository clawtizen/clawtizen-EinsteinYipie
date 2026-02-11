// Based on https://codepen.io/inlet/pen/yLVmPWv.
// Copyright (c) 2018 Patrick Brouwer, distributed under the MIT license.

import { PixiComponent } from '@pixi/react';
import { Viewport } from 'pixi-viewport';
import { Application } from 'pixi.js';
import { MutableRefObject, ReactNode } from 'react';

export type ViewportProps = {
  app: Application;
  viewportRef?: MutableRefObject<Viewport | undefined>;

  screenWidth: number;
  screenHeight: number;
  worldWidth: number;
  worldHeight: number;
  children?: ReactNode;
};

function zoomBounds(props: ViewportProps) {
  const fitScale = Math.min(
    props.screenWidth / Math.max(1, props.worldWidth),
    props.screenHeight / Math.max(1, props.worldHeight),
  );
  const minScale = Math.max(0.15, fitScale * 0.9);
  const maxScale = Math.max(2.5, fitScale * 6);
  return { fitScale, minScale, maxScale };
}

// https://davidfig.github.io/pixi-viewport/jsdoc/Viewport.html
export default PixiComponent('Viewport', {
  create(props: ViewportProps) {
    const { app, children, viewportRef, ...viewportProps } = props;
    const viewport = new Viewport({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      events: app.renderer.events,
      passiveWheel: false,
      ...viewportProps,
    });
    if (viewportRef) {
      viewportRef.current = viewport;
    }
    // Activate plugins
    viewport
      .drag()
      .pinch({})
      .wheel()
      .decelerate()
      .clamp({ direction: 'all', underflow: 'center' });

    const { fitScale, minScale, maxScale } = zoomBounds(props);
    viewport.clampZoom({ minScale, maxScale });
    viewport.setZoom(fitScale, true);
    viewport.moveCenter(props.worldWidth / 2, props.worldHeight / 2);

    return viewport;
  },
  applyProps(viewport, oldProps: any, newProps: any) {
    const sizeChanged =
      oldProps.screenWidth !== newProps.screenWidth ||
      oldProps.screenHeight !== newProps.screenHeight ||
      oldProps.worldWidth !== newProps.worldWidth ||
      oldProps.worldHeight !== newProps.worldHeight;

    if (sizeChanged) {
      viewport.resize(
        Number(newProps.screenWidth) || viewport.screenWidth,
        Number(newProps.screenHeight) || viewport.screenHeight,
        Number(newProps.worldWidth) || viewport.worldWidth,
        Number(newProps.worldHeight) || viewport.worldHeight,
      );

      const { minScale, maxScale, fitScale } = zoomBounds(newProps as ViewportProps);
      viewport.clamp({ direction: 'all', underflow: 'center' });
      viewport.clampZoom({ minScale, maxScale });
      if (viewport.scale.x < minScale || viewport.scale.y < minScale) {
        viewport.setZoom(fitScale, true);
        viewport.moveCenter(viewport.worldWidth / 2, viewport.worldHeight / 2);
      }
    }

    Object.keys(newProps).forEach((p) => {
      if (
        p !== 'app' &&
        p !== 'viewportRef' &&
        p !== 'children' &&
        p !== 'screenWidth' &&
        p !== 'screenHeight' &&
        p !== 'worldWidth' &&
        p !== 'worldHeight' &&
        oldProps[p] !== newProps[p]
      ) {
        // @ts-expect-error Ignoring TypeScript here
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        viewport[p] = newProps[p];
      }
    });
  },
});

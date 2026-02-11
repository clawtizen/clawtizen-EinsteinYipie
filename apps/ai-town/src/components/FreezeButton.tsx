import { useMutation, useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import Button from './buttons/Button';

const FREEZE_BUTTON_ENABLED = (() => {
  const raw = String(import.meta.env.VITE_ENABLE_WORLD_FREEZE_BUTTON ?? '')
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
})();

export default function FreezeButton() {
  if (!FREEZE_BUTTON_ENABLED) return null;

  const stopAllowed = useQuery(api.testing.stopAllowed) ?? false;
  const defaultWorld = useQuery(api.world.defaultWorldStatus);

  const frozen = defaultWorld?.status === 'stoppedByDeveloper';

  const unfreeze = useMutation(api.testing.resume);
  const freeze = useMutation(api.testing.stop);

  const flipSwitch = async () => {
    if (frozen) {
      await unfreeze();
    } else {
      await freeze();
    }
  };

  return !stopAllowed ? null : (
    <>
      <Button
        onClick={flipSwitch}
        className="hidden lg:block"
        title="冻结世界后，角色会先完成当前动作再停下。"
        imgUrl="/assets/star.svg"
      >
        {frozen ? '恢复运行' : '冻结世界'}
      </Button>
    </>
  );
}

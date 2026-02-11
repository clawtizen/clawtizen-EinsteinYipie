import Button from './Button';
import interactImg from '../../../assets/interact.svg';

export default function InteractButton({
  className,
  onEnter,
}: {
  className?: string;
  onEnter?: () => void;
}) {
  const enterTown = () => {
    onEnter?.();
    const target = document.getElementById('town-game');
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    window.location.hash = '#town-game';
  };

  return (
    <Button className={className} imgUrl={interactImg} onClick={enterTown}>
      进入小镇
    </Button>
  );
}

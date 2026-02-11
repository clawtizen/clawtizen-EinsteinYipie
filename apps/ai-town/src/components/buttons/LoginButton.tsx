import { SignInButton } from '@clerk/clerk-react';

export default function LoginButton() {
  return (
    <SignInButton>
      <button className="button text-white shadow-solid">
        <div className="inline-block bn-btn-inner">
          <span>Log in</span>
        </div>
      </button>
    </SignInButton>
  );
}

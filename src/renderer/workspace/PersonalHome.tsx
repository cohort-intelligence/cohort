interface Props {
  pending: boolean
  ready: boolean
  startChat(): void
}

export function PersonalHome({ pending, ready, startChat }: Props) {
  return (
    <section className="personal-home" aria-label="Instant home">
      <div className="personal-greeting">
        <h1>What's on your mind?</h1>
        <p>A quick question, a new idea, or somewhere to start.</p>
      </div>
      {!ready && !pending && (
        <button className="text-link" onClick={startChat}>
          Start a new chat
        </button>
      )}
      <p className="personal-privacy-note">Your Instant chats stay separate from your projects.</p>
    </section>
  )
}

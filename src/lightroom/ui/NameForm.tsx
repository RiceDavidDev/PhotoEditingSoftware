import { useState } from 'react'

/** A box to type a name into, with a button. Clears itself when used. */
export function NameForm({ label, button, onName, list }: { label: string; button: string; onName: (name: string) => void; list?: string }) {
  const [name, setName] = useState('')
  return (
    <form
      className="row new-name"
      onSubmit={(event) => {
        event.preventDefault()
        if (!name.trim()) return
        onName(name.trim())
        setName('')
      }}
    >
      <input value={name} placeholder={label} aria-label={label} list={list} onChange={(event) => setName(event.target.value)} />
      <button disabled={!name.trim()}>{button}</button>
    </form>
  )
}

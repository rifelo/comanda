import { salirVistaTablet } from "@/app/(admin)/vista-tablet/actions";

/** Strip on top of the owner's «Ver como la tablet»: what this is, and the way out. */
export function VistaAviso() {
  return (
    <form action={salirVistaTablet} className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2 text-[14px]" style={{ background: "var(--accent-soft, #fff4cc)", color: "var(--ink)" }}>
      <span>
        <b>Vista tablet:</b> así lo ve el equipo. Lo que hagas aquí cuenta de verdad.
      </span>
      <button type="submit" className="font-semibold underline" style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
        Salir de la vista tablet
      </button>
    </form>
  );
}

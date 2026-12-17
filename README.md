# Transcritor

Transcreva reuniões, aulas e vídeos no seu computador e gere um resumo com IA: decisões, tarefas e próximos passos.

- **Envie um arquivo** de áudio ou vídeo (mp3, m4a, wav, mp4, mov, mkv… até 2 GB).
- **Grave ao vivo** pelo navegador: o seu microfone e o som de uma aba (Meet, Zoom no navegador, YouTube…). Se a aba fechar no meio, o áudio fica salvo no navegador e dá para recuperar.
- **Resumo com IA** em um clique: tipo de reunião, objetivo, participantes, resumo, tarefas, decisões, próximos passos, problemas e insights.
- **Glossário**: ensine os nomes que a transcrição costuma errar (pessoas, empresas, produtos).
- Baixe a transcrição em `.txt` ou copie tudo pronto para colar no ChatGPT.

A transcrição usa o Whisper e o resumo usa um modelo aberto, os dois pela API da [Groq](https://groq.com), que tem plano gratuito.

## O que você precisa

1. **Node.js 22 ou mais novo**: baixe em [nodejs.org](https://nodejs.org) (versão LTS). Para conferir, rode `node -v` no terminal.
2. **Uma chave da Groq** (grátis): entre em [console.groq.com/keys](https://console.groq.com/keys), clique em *Create API Key* e copie.
3. **Google Chrome**, para gravar ao vivo.

Não precisa instalar banco de dados, ffmpeg nem mais nada: vem tudo junto.

## Instalação

```bash
git clone https://github.com/resolvaseunegocio/transcritor.git
cd transcritor
npm install
```

Crie o arquivo de configuração a partir do exemplo:

```bash
# Mac e Linux
cp .env.example .env.local

# Windows (PowerShell)
copy .env.example .env.local
```

Abra o `.env.local` e cole a sua chave depois de `GROQ_API_KEY=`.

## Como usar

```bash
npm run dev
```

Abra [http://127.0.0.1:3000](http://127.0.0.1:3000).

Para usar no dia a dia, a versão otimizada é mais rápida:

```bash
npm run build
npm start
```

### Gravar uma call

1. Clique em gravar e escolha a **aba** da reunião. Marque **"Compartilhar áudio da guia"**.
2. Permita o microfone.
3. A transcrição acontece em pedaços durante a gravação. Ao encerrar, ela fica pronta em segundos.

## Personalize o glossário

Abra [`lib/glossary.ts`](lib/glossary.ts) e troque os exemplos pelos nomes do seu contexto:

```ts
export const PEOPLE = [
  { name: 'Ana', role: 'sócia, cuida do comercial' },
]
export const ORGANIZATIONS = ['Minha Empresa']
export const KNOWN_MISSPELLINGS = [['Minha Impresa', 'Minha Empresa']]
```

Esses nomes vão para a transcrição (que passa a escrevê-los certo) e para o resumo. Para não usar glossário, deixe as listas vazias.

Para mudar o que o resumo extrai, edite as instruções em [`lib/ai-service.ts`](lib/ai-service.ts).

## Privacidade: o que fica onde

- **No seu computador**, na pasta `data/`: o banco com as transcrições e resumos e os arquivos enviados (que são apagados quando a transcrição termina). A pasta `data/` nunca vai para o git.
- **Na Groq**: o áudio e o texto são enviados para a API da Groq para transcrever e resumir. Leia a [política de dados da Groq](https://console.groq.com/docs/your-data) antes de usar com conversas sensíveis.
- Não há login: por isso o app só aceita acesso do próprio computador (`127.0.0.1`). Nem outras pessoas no mesmo Wi-Fi conseguem abrir. **Não tire essa proteção e não publique na internet do jeito que está.**

## Limites do plano gratuito da Groq

O plano grátis tem limite de áudio por hora. Se ele for atingido no meio de um arquivo, a transcrição **pausa** com o progresso salvo. Clique em **Retomar** mais tarde e ela continua de onde parou, sem gastar de novo o que já foi feito.

## Problemas comuns

| Sintoma | Solução |
| --- | --- |
| "Chave da Groq não configurada" | Crie o `.env.local` com a `GROQ_API_KEY` e reinicie o `npm run dev`. |
| Erro de sintaxe ou versão ao rodar | Atualize o Node para a versão 22 ou mais nova. |
| A gravação não capta o som da reunião | Ao escolher a aba, marque "Compartilhar áudio da guia". Funciona no Chrome. |
| Quero começar do zero | Pare o app e apague a pasta `data/`. |

## Para desenvolvedores

- Next.js 16 (App Router), React 19, Tailwind 4.
- Banco: [PGlite](https://pglite.dev), Postgres que roda dentro do Node e salva em `data/db`.
- Áudio: `ffmpeg-static` comprime e divide arquivos grandes antes de enviar para a Groq.
- `npm test` roda os testes, `npm run typecheck` confere os tipos e `npm run lint` confere o estilo.

## Licença

MIT

# index Introducción

Crea miniaplicaciones que se ejecutan en Cove. Usa modelos en el dispositivo, guarda datos en SQLite y añade texto revisado a los borradores del chat.

{{diagram}}

## create Crea una miniaplicación

Con Node.js 22 o posterior y npm, ejecuta estos comandos para probar el traductor en el navegador.

{{create}}

Pulsa **Try a sample**, elige un idioma y pulsa **Translate**. La demo usa un repertorio de frases. En el [inicio rápido](quickstart.html) aprenderás a traducir tu propio texto con un modelo.

## capabilities Qué puedes crear

- [Resume notas](generation.html) con un modelo local para que el usuario pueda editarlas antes de compartirlas en el chat.
- [Guarda una lista de lectura](storage.html) en la base SQLite privada de cada copia instalada.
- Con permiso del usuario, [importa texto](files.html), [toma una foto](camera.html) o [transcribe audio](speech.html).

## compatibility Comprueba la compatibilidad

Esta referencia cubre **{{count}} métodos en {{groups}} grupos** del SDK `{{version}}`. La versión instalada puede ofrecer menos métodos. Espera a que se resuelva `cove.ready` y comprueba cada función con `cove.supports`.

# quickstart Inicio rápido

Ejecuta Translator, modifica su comportamiento y pruébalo en el entorno aislado de Cove.

## setup Crea el proyecto

Instala Node.js 22 o posterior con npm. Elige un directorio nuevo cuyo nombre empiece por una letra minúscula. El generador incluye el SDK e instala TypeScript y esbuild.

{{create}}

Abre la URL local que aparece en la terminal. Pulsa **Try a sample**, elige el idioma y pulsa **Translate**. La demo funciona sin Cove. Detén el servidor con Ctrl+C.

## edit Edita la aplicación

Modifica `src/app.ts` y recarga la página. La demo y la aplicación instalada comparten este archivo. Pon las respuestas simuladas en `src/demo.ts`. El paquete instalable usa `src/host.ts` como punto de entrada.

## sandbox Prueba la aplicación en Cove

Instala la CLI de Cove y ejecuta `npm run preview` para ver resultados simulados. Para usar un modelo real, inicia un servidor local compatible con OpenAI y sustituye el puerto y el ID del modelo.

{{preview}}

Si no se encuentra la CLI, consulta la [guía de pruebas](testing.html). Cuando funcione la vista previa, [empaqueta la aplicación](packaging.html).

## template Empieza con Brief

Para crear resúmenes editables, ejecuta este comando desde el directorio superior. Brief también solicita `chat.attach` para añadir el texto revisado a un borrador.

{{brief}}

# architecture Cómo funciona

Cove ejecuta el HTML, los estilos y el código empaquetado en un entorno aislado del navegador. El anfitrión gestiona los permisos, la selección del modelo y el almacenamiento.

{{diagram}}

## startup Conexión con el anfitrión

Cove proporciona `/cove-sdk.js` durante la ejecución. El paquete npm usa esa conexión. Espera a `cove.ready` para recibir el contexto inicial de la vista antes de iniciar la aplicación y migrar la base de datos.

## permissions Solicita permisos

Declara solo las capacidades necesarias en `manifest.json`. Este es el [manifiesto de Translator](https://github.com/tokenfunplus/cove-sdk/blob/main/examples/js/translator/manifest.json).

{{manifest}}

Un método puede estar disponible sin que se haya concedido permiso. Inicia la generación y la selección de archivos a petición del usuario. Gestiona las denegaciones y permite cancelar.

## versions Adapta la interfaz a la vista

`cove.version` identifica la versión de Cove, `cove.sdkVersion` la API del anfitrión y la versión de npm los enlaces de programación. Los métodos disponibles pueden variar entre un panel, una vista integrada y un teléfono vinculado. [Suscríbete a los cambios de contexto](javascript.html#context) para actualizar los controles.

{{connection}}

# javascript JavaScript y TypeScript

Conecta un proyecto existente con Cove mediante el paquete ESM y las declaraciones de tipos de TypeScript incluidas.

## install Instala el SDK

```sh
npm install @tokenfunplus/cove-sdk
```

Los proyectos creados con el generador ya incluyen el SDK en `vendor/`. Empaqueta el código de la aplicación en `app.js` y carga primero el script del anfitrión en `index.html`.

{{connect}}

## context Detecta los métodos disponibles

Usa `cove` o `getCove()` dentro de Cove. En un navegador independiente, inyecta un [simulador](testing.html). La función recibe el contexto inicial y los cambios posteriores. Llama a la función devuelta al desmontar el componente.

{{context}}

## errors Gestiona los errores

Captura los rechazos de las promesas incluso cuando `supports` devuelva true. Si el usuario cierra un selector, puedes recibir `null`. Conserva el texto sin guardar y verifica el estado de los datos antes de repetir una escritura que haya agotado el tiempo de espera.

# bindings Otros lenguajes

Crea miniaplicaciones de escritorio con Java, Kotlin, Python, Dart, Go, Swift o Rust. Pulsa un lenguaje para abrir su ejemplo.

## tools Elige un compilador

{{tools}}

JavaScript y WebAssembly comparten los permisos del anfitrión. WebAssembly requiere una versión de escritorio y una CLI de vista previa compatibles con módulos empaquetados. Compila fuera del directorio de la aplicación y copia solo los archivos necesarios para la ejecución.

## archive Extrae el paquete

Usa Node.js 24.22.1, pnpm 10.11.0 y Make en el repositorio del SDK. Este ejemplo extrae Go. Consulta los [comandos de compilación](https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/compile.mjs) para cada lenguaje.

{{bindings}}

## bridge Conecta el puente

Para Go, coloca `app.wasm` junto al HTML de entrada y copia `wasm_exec.js` de la misma versión de Go. Carga los scripts en este orden.

{{go}}

Registra un único controlador por página. En `page.js`, espera a que esté listo y ejecuta el ejemplo. Devuelve una fila con el valor `Hello` en `message`.

{{run}}

Espera a que termine cada llamada antes de iniciar la siguiente. Si se solapan, la segunda se rechaza con `busy`.

# generation IA local y chat

Usa Brief para resumir notas y permitir que el usuario revise el resultado antes de añadirlo a un borrador del chat.

## setup Configura la aplicación

Declara `ai.generate` y `chat.attach` en el [manifiesto](architecture.html#permissions). Concede ambos permisos en Cove y selecciona un modelo local gestionado por Cove. El límite en UTF-8 es de 32 KiB para la instrucción y 16 KiB por cada texto añadido al borrador.

## review Separa la generación del envío

Llama a `summarize` al pulsar un botón y muestra el resultado en un editor. Llama a `addReviewedText` solo cuando el usuario lo confirme. Solo el usuario puede enviar el mensaje.

{{summarize}}

## cancel Permite cancelar

`generateLocal` requiere un modelo local. `generate` usa el destino seleccionado y puede pedir confirmación. Ofrece [ai.cancel](ai.html#cancel) durante la generación. Conserva las notas y deja que el usuario decida si quiere volver a intentarlo.

# storage Almacenamiento SQLite

Cada copia instalada tiene su propia base SQLite. Ejecuta estos fragmentos en orden en una aplicación nueva.

## migrate Crea una tabla

Ejecuta las [migraciones](sql.html#migrate) cuando el anfitrión esté listo. Cada matriz interna representa un paso. Si cambia el esquema, añade pasos al final y conserva los anteriores.

{{sql}}

## query Escribe y lee una nota

Vincula los valores con marcadores `?`. La consulta devuelve una lista de filas con los campos `id` y `body`.

{{query}}

## consistency Mantén la coherencia

Usa `sql.transaction` para cambios relacionados. Si se agota el tiempo de espera, consulta la base antes de repetir la escritura. Compara los valores de `dataVersion()` solo para comprobar si son iguales dentro de una misma sesión.

# testing Pruebas y simulación

Prueba la interfaz en un navegador y comprueba el comportamiento del anfitrión en el entorno aislado de Cove.

## mock Inyecta un simulador

Pasa el simulador a tu aplicación como `CoveSDK`. El ejemplo imprime `Summary of sample notes` y cambia a una vista integrada estrecha.

{{mock}}

El simulador ofrece los métodos incorporados y los controladores que le pases. No verifica permisos, persiste datos ni ejecuta modelos. Omite un controlador para probar una operación no disponible.

## preview Prueba el entorno aislado

Ejecuta `npm run preview` en el proyecto generado. Si no se encuentra la CLI, asigna a `COVEAPP_BIN` la ruta absoluta de `coveapp`. Prueba la cancelación, la falta de permisos y la selección del modelo en una copia instalada.

# packaging Empaquetado

Valida la miniaplicación e instala el archivo resultante en Cove.

## identity Elige identificadores estables

Configura `publisher` y `app` en `manifest.json` antes de distribuir la aplicación. Cada ID empieza por una letra minúscula y admite hasta 64 caracteres entre minúsculas, dígitos y guiones. Conserva ambos al actualizar.

## build Crea el archivo

Ejecuta estos comandos en el proyecto generado. El script valida el archivo antes de sustituir `<app-id>.coveapp`.

{{pack}}

Si ya tienes la aplicación compilada en `dist/`, puedes usar la CLI directamente.

{{cli}}

## install Instala y verifica

Abre el archivo en Cove. Concede los permisos solicitados y elige un modelo gestionado en el dispositivo. Prueba con tu propio texto para verificar la conexión con el anfitrión.

# types Tipos de datos

Importa estos tipos de `@tokenfunplus/cove-sdk` con `import type`. Comprueba si los campos opcionales existen antes de usarlos.

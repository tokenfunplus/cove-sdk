//! Blocking compatibility facade over the same asynchronous session.
use crate::{
    AsyncCove, CancellationToken, ConnectFailure, DesktopTools, DocumentMatch, LocalModel, Result,
};
use std::{
    future::Future,
    pin::pin,
    sync::{
        mpsc::{sync_channel, SyncSender},
        Arc,
    },
    task::{Context, Poll, Wake, Waker},
};

// The independent I/O runtime drives all sockets. Each synchronous caller
// parks on its own notification so nested calls (including disconnect from an
// update) never enter a second executor or steal the outer call's wakeup.
struct Notify(SyncSender<()>);

impl Wake for Notify {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }
    fn wake_by_ref(self: &Arc<Self>) {
        let _ = self.0.try_send(());
    }
}

pub(crate) fn wait<T>(future: impl Future<Output = T>) -> T {
    let (tx, rx) = sync_channel(1);
    let waker = Waker::from(Arc::new(Notify(tx)));
    let mut ctx = Context::from_waker(&waker);
    // A caller already inside a Tokio task cannot replenish its cooperative
    // budget until it returns. The synchronous adapter waits for real I/O only.
    let mut future = pin!(tokio::task::unconstrained(future));
    loop {
        match future.as_mut().poll(&mut ctx) {
            Poll::Ready(value) => return value,
            Poll::Pending => rx.recv().expect("the caller retains its own waker"),
        }
    }
}

/// Blocking desktop client. In asynchronous code prefer [AsyncCove].
#[derive(Clone)]
pub struct Cove(AsyncCove);

impl Cove {
    pub fn connect(pairing_code: &str) -> Result<Self> {
        wait(AsyncCove::connect(pairing_code)).map(Self)
    }

    pub fn connect_with_cancel(
        pairing_code: &str,
        cancellation: &CancellationToken,
    ) -> Result<Self> {
        wait(AsyncCove::connect_with_cancel(pairing_code, cancellation)).map(Self)
    }

    pub fn connect_detailed(
        pairing_code: &str,
        cancellation: &CancellationToken,
    ) -> std::result::Result<Self, ConnectFailure> {
        wait(AsyncCove::connect_detailed(pairing_code, cancellation)).map(Self)
    }

    pub fn cancel(&self) {
        self.0.cancel();
    }

    pub fn disconnect(&self) -> Result<()> {
        wait(self.0.disconnect())
    }

    pub fn disconnect_with_cancel(&self, cancellation: &CancellationToken) -> Result<()> {
        wait(self.0.disconnect_with_cancel(cancellation))
    }

    pub fn models(&self) -> Result<Vec<LocalModel>> {
        wait(self.0.models())
    }

    pub fn models_with_cancel(&self, cancellation: &CancellationToken) -> Result<Vec<LocalModel>> {
        wait(self.0.models_with_cancel(cancellation))
    }

    pub fn tools(&self) -> Result<DesktopTools> {
        wait(self.0.tools())
    }

    pub fn tools_with_cancel(&self, cancellation: &CancellationToken) -> Result<DesktopTools> {
        wait(self.0.tools_with_cancel(cancellation))
    }

    pub fn generate_local(&self, prompt: &str, model_id: &str) -> Result<String> {
        wait(self.0.generate_local(prompt, model_id))
    }

    pub fn generate_local_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        wait(
            self.0
                .generate_local_with_cancel(prompt, model_id, cancellation),
        )
    }

    pub fn generate_stream(
        &self,
        prompt: &str,
        model_id: &str,
        on_update: impl FnMut(&str),
    ) -> Result<String> {
        wait(self.0.generate_stream(prompt, model_id, on_update))
    }

    pub fn generate_stream_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
        on_update: impl FnMut(&str),
    ) -> Result<String> {
        wait(
            self.0
                .generate_stream_with_cancel(prompt, model_id, cancellation, on_update),
        )
    }

    pub fn generate_stream_events_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
        on_update: impl FnMut(&str, bool),
    ) -> Result<String> {
        wait(
            self.0
                .generate_stream_events_with_cancel(prompt, model_id, cancellation, on_update),
        )
    }

    pub fn recognize_text(&self, data: &[u8], name: &str, model_id: &str) -> Result<String> {
        wait(self.0.recognize_text(data, name, model_id))
    }

    pub fn recognize_text_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        wait(
            self.0
                .recognize_text_with_cancel(data, name, model_id, cancellation),
        )
    }

    pub fn transcribe(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        language: &str,
    ) -> Result<String> {
        wait(self.0.transcribe(data, name, model_id, language))
    }

    pub fn transcribe_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        model_id: &str,
        language: &str,
        cancellation: &CancellationToken,
    ) -> Result<String> {
        wait(
            self.0
                .transcribe_with_cancel(data, name, model_id, language, cancellation),
        )
    }

    pub fn generate_image(&self, prompt: &str, model_id: &str) -> Result<Vec<u8>> {
        wait(self.0.generate_image(prompt, model_id))
    }

    pub fn generate_image_with_cancel(
        &self,
        prompt: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Vec<u8>> {
        wait(
            self.0
                .generate_image_with_cancel(prompt, model_id, cancellation),
        )
    }

    pub fn search_document(
        &self,
        data: &[u8],
        name: &str,
        query: &str,
        model_id: &str,
    ) -> Result<Vec<DocumentMatch>> {
        wait(self.0.search_document(data, name, query, model_id))
    }

    pub fn search_document_with_cancel(
        &self,
        data: &[u8],
        name: &str,
        query: &str,
        model_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Vec<DocumentMatch>> {
        wait(
            self.0
                .search_document_with_cancel(data, name, query, model_id, cancellation),
        )
    }
}

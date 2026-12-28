use std::io;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Mutex, Semaphore};
use tokio::task::JoinHandle;

#[cfg(unix)]
type Parked = tokio::net::UnixStream;
#[cfg(not(unix))]
type Parked = TcpStream;

const PARKED: usize = 16;
const MAX_CONNECTIONS: usize = 128;
const APP_WAIT: Duration = Duration::from_secs(2);
const OPEN: [u8; 1] = [1];

pub struct Ingress {
    port: u16,
    parked: mpsc::Sender<Parked>,
    accept: JoinHandle<()>,
}

#[derive(Clone)]
pub struct IngressFeed {
    pub app_port: u16,
    parked: mpsc::Sender<Parked>,
}

pub struct IngressSocket {
    pub path: std::path::PathBuf,
    accept: JoinHandle<()>,
}

impl Ingress {
    pub async fn open() -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let (parked, waiting) = mpsc::channel(PARKED);
        let accept = tokio::spawn(accept_clients(listener, Arc::new(Mutex::new(waiting))));
        Ok(Self { port, parked, accept })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn feed(&self, app_port: u16) -> IngressFeed {
        IngressFeed { app_port, parked: self.parked.clone() }
    }
}

impl Drop for Ingress {
    fn drop(&mut self) {
        self.accept.abort();
    }
}

async fn accept_clients(listener: TcpListener, waiting: Arc<Mutex<mpsc::Receiver<Parked>>>) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut open = tokio::task::JoinSet::new();
    loop {
        while open.try_join_next().is_some() {}
        let Ok((client, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
        let waiting = waiting.clone();
        open.spawn(async move {
            let _ = serve(client, &waiting).await;
            drop(slot);
        });
    }
}

async fn serve(mut client: TcpStream, waiting: &Mutex<mpsc::Receiver<Parked>>) -> io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut app = tokio::time::timeout(APP_WAIT, async {
        loop {
            let mut app = waiting.lock().await.recv().await?;
            if app.write_all(&OPEN).await.is_ok() {
                return Some(app);
            }
        }
    })
    .await
    .ok()
    .flatten()
    .ok_or(io::ErrorKind::ConnectionRefused)?;
    tokio::io::copy_bidirectional(&mut client, &mut app).await?;
    Ok(())
}

impl IngressFeed {
    #[cfg(unix)]
    pub fn listen(self, path: std::path::PathBuf) -> io::Result<IngressSocket> {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::remove_file(&path);
        let listener = tokio::net::UnixListener::bind(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        let accept = tokio::spawn(async move {
            while let Ok((app, _)) = listener.accept().await {
                if self.parked.send(app).await.is_err() {
                    return;
                }
            }
        });
        Ok(IngressSocket { path, accept })
    }

    #[cfg(not(unix))]
    pub fn listen(self, _path: std::path::PathBuf) -> io::Result<IngressSocket> {
        Err(io::Error::other("the environment tunnel exists only on Unix"))
    }
}

impl Drop for IngressSocket {
    fn drop(&mut self) {
        self.accept.abort();
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(unix)]
pub fn park_in_sandbox(socket: &std::path::Path, app_port: u16) {
    for _ in 0..PARKED / 2 {
        let socket = socket.to_path_buf();
        std::thread::spawn(move || loop {
            if park_one(&socket, app_port).is_err() {
                std::thread::sleep(Duration::from_millis(250));
            }
        });
    }
}

#[cfg(not(unix))]
pub fn park_in_sandbox(_socket: &std::path::Path, _app_port: u16) {}

#[cfg(unix)]
fn park_one(socket: &std::path::Path, app_port: u16) -> io::Result<()> {
    use std::io::Read;
    let mut device = std::os::unix::net::UnixStream::connect(socket)?;
    let mut opened = [0u8; OPEN.len()];
    device.read_exact(&mut opened)?;
    std::thread::spawn(move || {
        let app = std::net::TcpStream::connect(("127.0.0.1", app_port)).or_else(|_| std::net::TcpStream::connect(("::1", app_port)));
        if let Ok(app) = app {
            let _ = crate::sandbox::copy_both(app, device);
        }
    });
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn a_client_on_the_device_reaches_the_app_through_the_parked_connections() {
        let dir = tempfile::tempdir().unwrap();
        let app = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let app_port = app.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = app.accept().await {
                tokio::spawn(async move {
                    let mut text = String::new();
                    s.read_to_string(&mut text).await.unwrap();
                    s.write_all(text.to_uppercase().as_bytes()).await.unwrap();
                });
            }
        });
        let ingress = Ingress::open().await.unwrap();
        let socket = ingress.feed(app_port).listen(dir.path().join("i.sock")).unwrap();
        park_in_sandbox(&socket.path, app_port);
        for i in 0..40 {
            let mut client = TcpStream::connect(("127.0.0.1", ingress.port())).await.unwrap();
            client.write_all(format!("hello {i}").as_bytes()).await.unwrap();
            client.shutdown().await.unwrap();
            let mut answer = String::new();
            client.read_to_string(&mut answer).await.unwrap();
            assert_eq!(answer, format!("HELLO {i}"));
        }
    }

    #[tokio::test]
    async fn without_an_app_the_connection_is_closed_and_the_port_stays_held() {
        let ingress = Ingress::open().await.unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", ingress.port())).await.unwrap();
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).await.unwrap();
        assert!(answer.is_empty());
        assert!(std::net::TcpListener::bind(("127.0.0.1", ingress.port())).is_err());
    }
}

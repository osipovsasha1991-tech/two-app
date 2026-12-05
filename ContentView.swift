import SwiftUI

struct ContentView: View {
    var body: some View {
        TabView {
            Text("Наша история")
                .tabItem {
                    Label("Главная", systemImage: "house")
                }

            Text("Наш календарь")
                .tabItem {
                    Label("Планы", systemImage: "calendar")
                }

            Text("Наши воспоминания")
                .tabItem {
                    Label("Фото", systemImage: "photo")
                }

            Text("Наша коллекция")
                .tabItem {
                    Label("Коллекция", systemImage: "heart")
                }

            Text("Мы")
                .tabItem {
                    Label("Мы", systemImage: "person.2")
                }
        }
    }
}
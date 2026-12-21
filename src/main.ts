import './style.css';
import './ui/shell/shell.css';
import './ui/coop/coop.css';
import { startApp } from './app/app';

void startApp(document.getElementById('app') ?? document.body);
